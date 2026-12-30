'use strict';

// Diamante Black — Fase 1: memoria viva minima.
// Guardar, buscar, corrigir e listar. Colecoes novas no MongoDB da Casa:
//   diamante_black_memorias, diamante_black_regras, diamante_black_conversas
// Este arquivo nao conhece a Casa por dentro: ele recebe as colecoes
// prontas (MongoDB de verdade ou a memoria local dos testes).

const crypto = require('crypto');
const { cortarEmPedacos, gerarPedacos, TETOS_ALIMENTAR, decidirTitulo } = require('./diamante-black-alimentar'); // NOVO 30/12: gerador sem teto + titulo automatico

const COLECOES = {
  memorias: 'diamante_black_memorias',
  regras: 'diamante_black_regras',
  conversas: 'diamante_black_conversas',
  documentos: 'diamante_black_documentos',
  pedacos: 'diamante_black_pedacos',
};

const NIVEIS = ['so_pai', 'familia', 'publico'];

// Quem esta falando enxerga o que:
// so_pai ve tudo; familia ve familia e publico; publico so ve publico.
const NIVEIS_VISIVEIS = {
  so_pai: ['so_pai', 'familia', 'publico'],
  familia: ['familia', 'publico'],
  publico: ['publico'],
};

// Tetos para o Render gratis de 512 MB (ajuste da Turquesa, 2026-12-29):
// nada grande entra nem carrega inteiro na memoria do processo.
const TETOS = {
  textoEnsinamento: 4000,   // caracteres por ensinamento
  titulo: 120,              // caracteres do titulo
  etiquetas: 12,            // quantidade maxima de etiquetas
  etiqueta: 40,             // caracteres por etiqueta
  candidatosBusca: 200,     // maximo de candidatos lidos por busca
  lista: 50,                // maximo de itens por lista
  resumoLista: 280,         // caracteres do texto na lista resumida
  conversa: 2000,           // caracteres guardados de pergunta/resposta
  prazoConversaDias: 90,    // conversa guardada expira depois disso
};

const PALAVRAS_VAZIAS = new Set([
  'a', 'o', 'e', 'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
  'um', 'uma', 'que', 'qual', 'quais', 'como', 'quando', 'onde', 'por', 'para',
  'com', 'sem', 'se', 'eu', 'voce', 'ele', 'ela', 'meu', 'minha', 'seu', 'sua',
  'isso', 'isto', 'aquilo', 'foi', 'era', 'sao', 'esta', 'estao', 'tem', 'sobre',
]);

// Segredo nunca entra na memoria: chave, token, cookie ou senha com valor.
const PADRAO_SEGREDO = /(api[_-]?key|apikey|token|senha|password|cookie|secret)\s*[:=]\s*\S+|sk-[A-Za-z0-9_-]{16,}/i;

function normalizar(texto) {
  return String(texto || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

function palavrasDe(texto) {
  return normalizar(texto)
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length >= 3 && !PALAVRAS_VAZIAS.has(p));
}

// NOVO (30/12/2026, bug provado no Poco): a pergunta do pai usa a
// palavra do assunto ("trabalho", "moro", "aparelho") e a memoria
// guarda a palavra do fato ("carpinteiro", "mora", "celular"). Sem
// ponte entre as duas, a nota era zero e ele dizia que nao sabia o
// que tinha acabado de aprender. Isto so traduz a pergunta para a
// busca; a resposta continua vindo da memoria real, nada inventado.
const CONCEITOS_MEMORIA = {
  trabalho: ['carpinteiro', 'forma', 'experiencia', 'profissao', 'obra', 'servico', 'emprego'],
  emprego: ['trabalho', 'carpinteiro', 'obra', 'vaga'],
  profissao: ['carpinteiro', 'trabalho', 'experiencia'],
  moro: ['mora', 'muritiba', 'cidade', 'casa'],
  mora: ['moro', 'muritiba', 'cidade'],
  moradia: ['mora', 'muritiba', 'cidade', 'casa'],
  cidade: ['mora', 'muritiba'],
  aparelho: ['celular', 'poco', 'telefone', 'computador'],
  celular: ['aparelho', 'poco', 'telefone'],
  telefone: ['celular', 'poco', 'aparelho'],
  sabe: ['oficial', 'pai', 'anderson'],
  conhece: ['oficial', 'pai', 'anderson'],
  nome: ['anderson', 'oficial', 'pai'],
  familia: ['esposa', 'pai', 'casa'],
  projeto: ['casa', 'bot', 'acervo', 'manga', 'diamante'],
  projetos: ['casa', 'bot', 'acervo', 'manga', 'diamante'],
};

function expandirPergunta(palavras) {
  const expandidas = new Set(palavras);
  for (const palavra of palavras) {
    for (const ligada of CONCEITOS_MEMORIA[palavra] || []) expandidas.add(ligada);
    // Raiz curta aproxima conjugacao: moro/mora, trabalho/trabalha.
    if (palavra.length >= 4) expandidas.add(palavra.slice(0, -1));
  }
  return [...expandidas];
}

// Pergunta sobre o proprio pai: se nenhuma palavra casar, o pai
// ainda ve as memorias dele mais importantes/recentes como contexto
// (so no nivel so_pai; familia/publico nunca ganham esta rede).
function perguntaSobreOPai(pergunta) {
  return /\b(meu|minha|meus|minhas|eu|pai|oficial|moro|trabalho)\b/.test(normalizar(pergunta));
}

function novoId() {
  return crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
}

function hoje() {
  return new Date().toISOString();
}

function validarNivel(nivel) {
  return NIVEIS.includes(nivel) ? nivel : 'so_pai';
}

function contemSegredo(texto) {
  return PADRAO_SEGREDO.test(String(texto || ''));
}

// Colecao simples em memoria, so para teste local sem MongoDB.
// Imita o minimo do driver do Mongo: insertOne, find, updateOne.
function colecaoLocal() {
  const itens = [];
  return {
    itens,
    async insertOne(doc) { itens.push(doc); return { insertedId: doc._id }; },
    // NOVO (30/12/2026): lote para alimentar livro inteiro.
    async insertMany(docs) { for (const d of docs) itens.push(d); return { insertedCount: docs.length }; },
    find(filtro = {}) {
      let achados = itens.filter((doc) =>
        Object.entries(filtro).every(([campo, valor]) => doc[campo] === valor));
      const cursor = {
        sort(ordem = {}) {
          const campos = Object.entries(ordem);
          achados = achados.slice().sort((a, b) => {
            for (const [campo, direcao] of campos) {
              if (a[campo] < b[campo]) return -1 * direcao;
              if (a[campo] > b[campo]) return 1 * direcao;
            }
            return 0;
          });
          return cursor;
        },
        limit(n) { achados = achados.slice(0, n); return cursor; },
        // NOVO (30/12/2026): paginacao da busca em lotes.
        skip(n) { achados = achados.slice(n); return cursor; },
        toArray: async () => achados.slice(),
      };
      return cursor;
    },
    async updateOne(filtro, atualizacao) {
      const doc = itens.find((d) =>
        Object.entries(filtro).every(([campo, valor]) => d[campo] === valor));
      if (doc && atualizacao && atualizacao.$set) Object.assign(doc, atualizacao.$set);
      return { matchedCount: doc ? 1 : 0 };
    },
    // NOVO (30/12/2026): excluir documento com confirmacao do pai.
    async deleteOne(filtro) {
      const i = itens.findIndex((d) =>
        Object.entries(filtro).every(([campo, valor]) => d[campo] === valor));
      if (i < 0) return { deletedCount: 0 };
      itens.splice(i, 1); return { deletedCount: 1 };
    },
    async deleteMany(filtro) {
      let apagados = 0;
      for (let i = itens.length - 1; i >= 0; i--) {
        if (Object.entries(filtro).every(([campo, valor]) => itens[i][campo] === valor)) { itens.splice(i, 1); apagados += 1; }
      }
      return { deletedCount: apagados };
    },
  };
}

// Le no maximo "limite" candidatos, mais importantes e recentes primeiro,
// sem carregar a colecao inteira na memoria do processo.
async function lerCandidatos(colecao, filtro, limite) {
  let cursor = colecao.find(filtro);
  if (cursor && typeof cursor.sort === 'function') {
    cursor = cursor.sort({ importancia: -1, data: -1 });
  }
  if (cursor && typeof cursor.limit === 'function') {
    cursor = cursor.limit(limite);
  }
  const lista = await lerTodos(cursor);
  return lista.slice(0, limite);
}

async function lerTodos(cursorOuLista) {
  if (Array.isArray(cursorOuLista)) return cursorOuLista;
  if (cursorOuLista && typeof cursorOuLista.toArray === 'function') return cursorOuLista.toArray();
  return [];
}

class MemoriaDiamanteBlack {
  // colecoes: { memorias, regras, conversas } — objetos do MongoDB
  // (db.collection(nome)) ou colecaoLocal() nos testes.
  constructor(colecoes) {
    if (!colecoes || !colecoes.memorias || !colecoes.regras || !colecoes.conversas) {
      throw new Error('MemoriaDiamanteBlack precisa das colecoes memorias, regras e conversas.');
    }
    this.memorias = colecoes.memorias;
    this.regras = colecoes.regras;
    this.conversas = colecoes.conversas;
    // NOVO Fase 3: documentos/pedacos opcionais para nao quebrar
    // quem montava a memoria so com as 3 colecoes da Fase 1.
    this.documentos = colecoes.documentos || null;
    this.pedacos = colecoes.pedacos || null;
  }

  // Ensinar texto (Fase 1). Nasce so_pai se o nivel nao for dito.
  async ensinar({ titulo, texto, tipo = 'ensinamento', fonte = 'oficial, texto', quemEnsinou = 'pai', nivel = 'so_pai', etiquetas = [], importancia = 1 } = {}) {
    if (!texto || !String(texto).trim()) throw new Error('Ensinamento vazio nao entra na memoria.');
    if (String(texto).length > TETOS.textoEnsinamento) {
      throw new Error('Ensinamento maior que o teto de ' + TETOS.textoEnsinamento + ' caracteres. Divide em partes e ensina uma por vez.');
    }
    const etiquetasLimpas = (Array.isArray(etiquetas) ? etiquetas : [])
      .slice(0, TETOS.etiquetas)
      .map((e) => normalizar(e).slice(0, TETOS.etiqueta))
      .filter(Boolean);
    if (contemSegredo(texto) || contemSegredo(titulo) || contemSegredo(fonte) ||
        etiquetasLimpas.some((e) => contemSegredo(e))) {
      throw new Error('Isso parece segredo (chave, token, cookie ou senha). Segredo nao entra na memoria.');
    }
    const memoria = {
      _id: novoId(),
      titulo: String(titulo || texto).trim().slice(0, TETOS.titulo),
      texto: String(texto).trim(),
      tipo,
      fonte,
      data: hoje(),
      quem_ensinou: quemEnsinou,
      nivel: validarNivel(nivel),
      importancia: Number(importancia) || 1,
      etiquetas: etiquetasLimpas,
      estado: 'ativa',
      versao: 1,
      historico: [],
    };
    await this.memorias.insertOne(memoria);
    return memoria;
  }

  // Busca por palavra e etiqueta, respeitando o nivel de quem pergunta.
  // Devolve memorias ativas ordenadas por relevancia, com a nota da busca.
  async buscar(pergunta, { nivel = 'so_pai', limite = 5 } = {}) {
    const palavras = palavrasDe(pergunta);
    const visiveis = NIVEIS_VISIVEIS[validarNivel(nivel)] || NIVEIS_VISIVEIS.publico;
    const todas = await lerCandidatos(this.memorias, { estado: 'ativa' }, TETOS.candidatosBusca);
    const pontuadas = [];
    for (const memoria of todas) {
      if (!visiveis.includes(memoria.nivel)) continue;
      let nota = 0;
      const titulo = normalizar(memoria.titulo);
      const texto = normalizar(memoria.texto);
      const etiquetas = (memoria.etiquetas || []).map(normalizar);
      for (const palavra of palavras) {
        if (etiquetas.includes(palavra)) nota += 4;
        if (titulo.includes(palavra)) nota += 3;
        if (texto.includes(palavra)) nota += 1;
      }
      if (nota > 0) pontuadas.push({ memoria, nota: nota + (memoria.importancia || 1) * 0.1 });
    }
    // NOVO (30/12/2026): segunda passada so quando a palavra exata
    // nao achou nada — ponte de significado e, por ultimo, a rede
    // pessoal do pai. Nivel continua mandando: so entra memoria
    // visivel para quem pergunta.
    if (pontuadas.length === 0) {
      const expandidas = expandirPergunta(palavras);
      for (const memoria of todas) {
        if (!visiveis.includes(memoria.nivel)) continue;
        const alvo = normalizar(`${memoria.titulo} ${memoria.texto} ${(memoria.etiquetas || []).join(' ')}`);
        let nota = 0;
        for (const palavra of expandidas) if (alvo.includes(palavra)) nota += 1;
        if (nota > 0) pontuadas.push({ memoria, nota: nota * 0.5 + (memoria.importancia || 1) * 0.1 });
      }
    }
    if (pontuadas.length === 0 && validarNivel(nivel) === 'so_pai' && perguntaSobreOPai(pergunta)) {
      for (const memoria of todas.filter((m) => visiveis.includes(m.nivel)).slice(0, limite)) {
        pontuadas.push({ memoria, nota: 0.1 });
      }
    }
    pontuadas.sort((a, b) => b.nota - a.nota);
    return pontuadas.slice(0, limite).map((p) => ({ ...p.memoria, nota_busca: Math.round(p.nota * 10) / 10 }));
  }

  async buscarRegras(pergunta, { nivel = 'so_pai', limite = 5 } = {}) {
    const palavras = palavrasDe(pergunta);
    const visiveis = NIVEIS_VISIVEIS[validarNivel(nivel)] || NIVEIS_VISIVEIS.publico;
    const todas = await lerCandidatos(this.regras, { estado: 'ativa' }, TETOS.candidatosBusca);
    const pontuadas = [];
    for (const regra of todas) {
      // Regra antiga sem nivel e tratada como so_pai: correcao
      // particular do pai nunca vaza para familia/publico.
      if (!visiveis.includes(validarNivel(regra.nivel))) continue;
      const alvo = normalizar(`${regra.quando} ${regra.faca} ${regra.exemplo_errado || ''}`);
      let nota = 0;
      for (const palavra of palavras) if (alvo.includes(palavra)) nota += 1;
      if (nota > 0) pontuadas.push({ regra, nota });
    }
    pontuadas.sort((a, b) => b.nota - a.nota);
    return pontuadas.slice(0, limite).map((p) => p.regra);
  }

  // Corrigir nao apaga: cria versao nova, aposenta a velha e guarda o
  // caminho para desfazer. Se vier "quando/faca", vira regra tambem.
  async corrigir({ id, titulo, textoCerto, quando, faca, exemploErrado, nivel = 'so_pai', quemCorrigiu = 'pai' } = {}) {
    if ([titulo, textoCerto, quando, faca, exemploErrado].some((campo) => contemSegredo(campo))) {
      throw new Error('Isso parece segredo (chave, token, cookie ou senha). Segredo nao entra na correcao nem na regra.');
    }
    if (textoCerto && String(textoCerto).length > TETOS.textoEnsinamento) {
      throw new Error('Correcao maior que o teto de ' + TETOS.textoEnsinamento + ' caracteres. Divide em partes.');
    }
    const ativas = await lerCandidatos(this.memorias, { estado: 'ativa' }, TETOS.candidatosBusca);
    const velha = ativas.find((m) => (id && m._id === id) ||
      (titulo && normalizar(m.titulo) === normalizar(titulo)));
    let nova = null;
    if (velha && textoCerto) {
      nova = {
        ...velha,
        _id: novoId(),
        texto: String(textoCerto).trim(),
        data: hoje(),
        versao: (velha.versao || 1) + 1,
        historico: [...(velha.historico || []), { versao: velha.versao || 1, texto: velha.texto, data: velha.data }],
      };
      await this.memorias.insertOne(nova);
      await this.memorias.updateOne({ _id: velha._id }, { $set: { estado: 'aposentada', substituida_por: nova._id } });
    }
    let regra = null;
    if (quando && faca) {
      regra = {
        _id: novoId(),
        quando: String(quando).trim(),
        faca: String(faca).trim(),
        exemplo_errado: exemploErrado ? String(exemploErrado).trim() : null,
        exemplo_certo: textoCerto ? String(textoCerto).trim() : null,
        data: hoje(),
        quem_corrigiu: quemCorrigiu,
        nivel: validarNivel(nivel),
        estado: 'ativa',
      };
      await this.regras.insertOne(regra);
    }
    if (!nova && !regra) throw new Error('Correcao sem memoria achada e sem regra (quando/faca). Nada foi mudado.');
    return { memoria: nova, regra, aposentada: velha && nova ? velha._id : null };
  }

  async listar({ nivel = 'so_pai', limite = TETOS.lista, resumida = false } = {}) {
    const visiveis = NIVEIS_VISIVEIS[validarNivel(nivel)] || NIVEIS_VISIVEIS.publico;
    const tetoLista = Math.min(Number(limite) || TETOS.lista, TETOS.lista);
    const todas = await lerCandidatos(this.memorias, { estado: 'ativa' }, TETOS.candidatosBusca);
    return todas
      .filter((m) => visiveis.includes(m.nivel))
      .sort((a, b) => String(b.data).localeCompare(String(a.data)))
      .slice(0, tetoLista)
      .map((m) => (resumida && m.texto.length > TETOS.resumoLista
        ? { ...m, texto: m.texto.slice(0, TETOS.resumoLista) + '...', resumida: true }
        : m));
  }

  // NOVO Fase 3: alimentar com conteudo grande. Documento guarda a
  // fonte; pedacos guardam o texto cortado com titulo/fonte/nivel.
  async alimentar({ titulo, texto, fonte = 'oficial, alimentar', formato = 'textao', nivel = 'so_pai', etiquetas = [], quemEnsinou = 'pai', nomeArquivo = '' } = {}) { // NOVO 30/12: nomeArquivo pro titulo automatico
    if (!this.documentos || !this.pedacos) throw new Error('Alimentar nao ligado: faltam colecoes documentos/pedacos.');
    if (!texto || !String(texto).trim()) throw new Error('Conteudo vazio nao entra.');
    if (contemSegredo(texto) || contemSegredo(titulo) || contemSegredo(fonte)) {
      throw new Error('Isso parece segredo (chave, token, cookie ou senha). Segredo nao entra na memoria.');
    }
    // NOVO (30/12/2026, ordem do dono): sem teto de caracteres nem
    // de pedacos. Corta em gerador e grava em lotes de 100 no
    // MongoDB, sem montar o livro inteiro em lista na memoria.
    const etiquetasLimpas = (Array.isArray(etiquetas) ? etiquetas : []).slice(0, TETOS.etiquetas)
      .map((e) => normalizar(e).slice(0, TETOS.etiqueta)).filter(Boolean);
    // NOVO (30/12/2026, pedido do dono): aviso de duplicado e titulo
    // automatico. Impressao digital do conteudo: o mesmo conteudo de
    // novo nao entra duas vezes, volta aviso com o documento que ja
    // esta guardado. Documento velho sem impressao: mesmo tamanho,
    // mesma fonte e mesmo titulo tambem conta como duplicado.
    const impressaoDigital = crypto.createHash('sha256').update(String(texto)).digest('hex');
    const existentes = await lerCandidatos(this.documentos, { estado: 'ativa' }, 500);
    const duplicado = existentes.find((d) => d.impressao_digital
      ? d.impressao_digital === impressaoDigital
      : (d.caracteres === String(texto).length && d.fonte === fonte
        && normalizar(d.titulo) === normalizar(titulo || '')));
    if (duplicado) {
      return { documento: duplicado, pedacos: duplicado.total_pedacos || 0, duplicado: true,
        titulo_automatico: false,
        aviso: 'Duplicado: esse conteudo ja esta guardado como "' + duplicado.titulo + '" (' + (duplicado.total_pedacos || 0) + ' pedacos). Nao guardei de novo.' };
    }
    const tituloDecidido = decidirTitulo({ titulo, nomeArquivo, texto,
      titulosExistentes: existentes.map((d) => d.titulo) });
    const documento = {
      _id: novoId(), titulo: tituloDecidido.titulo.slice(0, TETOS.titulo),
      titulo_automatico: tituloDecidido.automatico, impressao_digital: impressaoDigital,
      fonte, formato, nivel: validarNivel(nivel), etiquetas: etiquetasLimpas,
      caracteres: String(texto).length, total_pedacos: 0,
      quem_ensinou: quemEnsinou, data: hoje(), estado: 'ativa',
    };
    await this.documentos.insertOne(documento);
    let total = 0; let lote = [];
    const gravarLote = async () => {
      if (!lote.length) return;
      if (typeof this.pedacos.insertMany === 'function') await this.pedacos.insertMany(lote);
      else for (const doc of lote) await this.pedacos.insertOne(doc);
      lote = [];
    };
    try {
      for (const pedacoTexto of gerarPedacos(texto)) {
        total += 1;
        lote.push({
          _id: novoId(), documento_id: documento._id, ordem: total,
          titulo: documento.titulo, texto: pedacoTexto, fonte,
          formato, nivel: documento.nivel, etiquetas: etiquetasLimpas,
          importancia: 1, data: documento.data, estado: 'ativa',
        });
        if (lote.length >= (TETOS_ALIMENTAR.lotePedacos || 100)) await gravarLote();
      }
      await gravarLote();
    } catch (erro) {
      // Falha no meio fica visivel no documento, nada fingido.
      try { await this.documentos.updateOne({ _id: documento._id }, { $set: { total_pedacos: total, estado: 'incompleto' } }); } catch (e) {}
      throw erro;
    }
    if (!total) throw new Error('Nao consegui cortar esse conteudo em pedacos.');
    documento.total_pedacos = total;
    try { await this.documentos.updateOne({ _id: documento._id }, { $set: { total_pedacos: total } }); } catch (e) {}
    // NOVO (30/12/2026): aviso quando o titulo nasceu automatico.
    return { documento, pedacos: total, duplicado: false,
      titulo_automatico: tituloDecidido.automatico,
      aviso: tituloDecidido.automatico
        ? 'Titulo automatico: "' + documento.titulo + '" (' + tituloDecidido.motivo + ').'
        : (tituloDecidido.motivo || null) };
  }

  // NOVO Fase 3: busca RAG nos pedacos, respeitando nivel.
  async buscarPedacos(pergunta, { nivel = 'so_pai', limite = 6 } = {}) {
    if (!this.pedacos) return [];
    const visiveis = NIVEIS_VISIVEIS[validarNivel(nivel)] || NIVEIS_VISIVEIS.publico;
    const palavras = expandirPergunta(palavrasDe(pergunta));
    // NOVO (30/12/2026): varre TODOS os pedacos em lotes de 500,
    // guardando so os melhores — livro inteiro buscavel sem
    // carregar a colecao inteira na memoria do Render.
    let melhores = [];
    const LOTE_BUSCA = 500;
    for (let inicio = 0; ; inicio += LOTE_BUSCA) {
      let cursor = this.pedacos.find({ estado: 'ativa' });
      if (cursor && typeof cursor.sort === 'function') cursor = cursor.sort({ importancia: -1, data: -1 });
      if (cursor && typeof cursor.skip === 'function') cursor = cursor.skip(inicio);
      if (cursor && typeof cursor.limit === 'function') cursor = cursor.limit(LOTE_BUSCA);
      const lote = await lerTodos(cursor);
      if (!lote.length) break;
      for (const pedaco of lote) {
        if (!visiveis.includes(pedaco.nivel)) continue;
        const titulo = normalizar(pedaco.titulo); const texto = normalizar(pedaco.texto);
        const etiquetas = (pedaco.etiquetas || []).map(normalizar);
        let nota = 0;
        for (const palavra of palavras) {
          if (etiquetas.includes(palavra)) nota += 4;
          if (titulo.includes(palavra)) nota += 3;
          if (texto.includes(palavra)) nota += 1;
        }
        if (nota > 0) melhores.push({ pedaco, nota });
      }
      melhores.sort((a, b) => b.nota - a.nota);
      melhores = melhores.slice(0, limite);
      if (lote.length < LOTE_BUSCA) break;
      // Sem skip na colecao, nao repete o mesmo lote para sempre.
      if (!(this.pedacos.find({}) && typeof this.pedacos.find({}).skip === 'function')) break;
    }
    return melhores.map((p) => ({ ...p.pedaco, nota_busca: p.nota }));
  }

  async listarDocumentos({ nivel = 'so_pai', limite = 50 } = {}) {
    if (!this.documentos) return [];
    const visiveis = NIVEIS_VISIVEIS[validarNivel(nivel)] || NIVEIS_VISIVEIS.publico;
    const todos = await lerCandidatos(this.documentos, { estado: 'ativa' }, 200);
    return todos.filter((d) => visiveis.includes(d.nivel))
      .sort((a, b) => String(b.data).localeCompare(String(a.data))).slice(0, limite);
  }

  // NOVO (30/12/2026, pedido do dono): excluir documento guardado,
  // com os pedacos dele. So a rota do pai chama, e so com
  // confirmacao explicita. Sem documento, erro claro, nada fingido.
  async excluirDocumento(id) {
    if (!this.documentos || !this.pedacos) throw new Error('Excluir nao ligado: faltam colecoes documentos/pedacos.');
    if (!id || !String(id).trim()) throw new Error('Manda o id do documento pra excluir.');
    const todos = await lerCandidatos(this.documentos, {}, 500);
    const documento = todos.find((d) => String(d._id) === String(id));
    if (!documento) { const erro = new Error('Documento nao achado: nada foi excluido.'); erro.codigo = 404; throw erro; }
    let pedacosExcluidos = 0;
    if (typeof this.pedacos.deleteMany === 'function') {
      const r = await this.pedacos.deleteMany({ documento_id: documento._id });
      pedacosExcluidos = (r && r.deletedCount) || 0;
    }
    if (typeof this.documentos.deleteOne !== 'function') throw new Error('Colecao sem deleteOne: nao consegui excluir.');
    const rDoc = await this.documentos.deleteOne({ _id: documento._id });
    if (!rDoc || !rDoc.deletedCount) throw new Error('Nao consegui excluir o documento.');
    return { documento, pedacos_excluidos: pedacosExcluidos };
  }

  // NOVO Fase 3: dialogo anterior tambem e memoria buscavel.
  async buscarConversas(pergunta, { nivel = 'so_pai', limite = 3 } = {}) {
    const visiveis = NIVEIS_VISIVEIS[validarNivel(nivel)] || NIVEIS_VISIVEIS.publico;
    const palavras = palavrasDe(pergunta);
    const todas = await lerCandidatos(this.conversas, {}, 200);
    const pontuadas = [];
    for (const conversa of todas) {
      if (!visiveis.includes(validarNivel(conversa.nivel))) continue;
      const alvo = normalizar(`${conversa.pergunta} ${conversa.resposta}`);
      let nota = 0;
      for (const palavra of palavras) if (alvo.includes(palavra)) nota += 1;
      if (nota >= 2) pontuadas.push({ conversa, nota });
    }
    pontuadas.sort((a, b) => b.nota - a.nota);
    return pontuadas.slice(0, limite).map((p) => p.conversa);
  }

  async guardarConversa({ quem = 'pai', nivel = 'so_pai', pergunta, resposta, memoriasUsadas = [] } = {}) {
    // Segredo nunca fica guardado nem na conversa: sai antes de salvar.
    const limpar = (texto) => (contemSegredo(texto)
      ? '[segredo removido antes de guardar]'
      : String(texto || '').slice(0, TETOS.conversa));
    const expira = new Date(Date.now() + TETOS.prazoConversaDias * 24 * 60 * 60 * 1000);
    const conversa = {
      _id: novoId(),
      quem,
      nivel: validarNivel(nivel),
      pergunta: limpar(pergunta),
      resposta: limpar(resposta),
      memorias_usadas: memoriasUsadas,
      data: hoje(),
      expira_em: expira, // Date: o indice TTL do Mongo apaga no prazo
    };
    await this.conversas.insertOne(conversa);
    return conversa;
  }
}

module.exports = {
  MemoriaDiamanteBlack,
  colecaoLocal,
  COLECOES,
  NIVEIS,
  NIVEIS_VISIVEIS,
  normalizar,
  palavrasDe,
  contemSegredo,
  TETOS,
};
