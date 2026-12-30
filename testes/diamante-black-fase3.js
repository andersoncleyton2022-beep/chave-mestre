'use strict';
// Prova Fase 3: alimentar textao/TXT/PDF, RAG, nivel, aprendizado conversa.
const assert=require('assert'); const zlib=require('zlib');
const {MemoriaDiamanteBlack,colecaoLocal}=require('../lib/diamante-black-memoria');
const {criarHandlers}=require('../routes/diamante-black');
const {cortarEmPedacos,extrairTexto}=require('../lib/diamante-black-alimentar');
function fakeRes(){return{statusCode:null,corpo:null,status(c){this.statusCode=c;return this;},json(b){this.corpo=b;return this;}};}
function pdfTeste(texto){
  const stream=zlib.deflateSync(Buffer.from('BT /F1 12 Tf 72 720 Td ('+texto+') Tj ET','latin1'));
  return Buffer.concat([Buffer.from('%PDF-1.4\n1 0 obj<</Length '+stream.length+'/Filter/FlateDecode>>stream\n','latin1'),stream,Buffer.from('\nendstream endobj\n%%EOF','latin1')]);
}
async function main(){
  assert.ok(cortarEmPedacos('a '.repeat(2000)).length>1); console.log('OK 1 chunk');
  const pdf=extrairTexto({nome:'x.pdf',base64:pdfTeste('Carpinteiro de forma em Muritiba com Poco C65').toString('base64')});
  assert.ok(pdf.texto.includes('Muritiba')); console.log('OK 2 pdf');
  const memoria=new MemoriaDiamanteBlack({memorias:colecaoLocal(),regras:colecaoLocal(),conversas:colecaoLocal(),documentos:colecaoLocal(),pedacos:colecaoLocal()});
  const handlers=criarHandlers({memoria,personalidadeAtual:'(pers)',verificarChave:async(req)=>req.headers['x-chave']==='pai'?{ok:true,nivel:'so_pai',quem:'pai'}:{ok:true,nivel:'publico',quem:'grupo'},
    chamarCerebro:async({pedacos,memorias})=>pedacos.length?pedacos.map(p=>p.texto).join(' '):(memorias.length?memorias.map(m=>m.texto).join(' '):'nao sei')});
  const pai=b=>({headers:{'x-chave':'pai'},body:b}); const pub=b=>({headers:{'x-chave':'x'},body:b});
  let res=fakeRes();
  const textao=('O oficial e carpinteiro de forma com 13 anos de experiencia em Muritiba-BA.\n\n'+'A Casa Chave Mestra guarda as chaves e o Diamante Bot responde no WhatsApp. '.repeat(40));
  await handlers.alimentar(pai({titulo:'Oficial e projetos',texto:textao,etiquetas:['oficial','projetos']}),res);
  assert.strictEqual(res.statusCode,201,JSON.stringify(res.corpo)); assert.ok(res.corpo.documento.pedacos>=2);
  console.log('OK 3 alimentar textao',res.corpo.documento.pedacos,'pedacos');
  res=fakeRes(); await handlers.alimentar(pai({nome:'nota.txt',tipo:'text/plain',base64:Buffer.from('O Mangá narra com voz neural e guarda baloes no MongoDB.').toString('base64')}),res);
  assert.strictEqual(res.statusCode,201); console.log('OK 4 alimentar TXT');
  res=fakeRes(); await handlers.conversar(pai({mensagem:'Onde o Mangá guarda os baloes?'}),res);
  assert.ok(res.corpo.pedacos_usados.length>=1); assert.ok(res.corpo.resposta.includes('MongoDB'));
  console.log('OK 5 RAG acha pedaco com fonte',res.corpo.pedacos_usados[0].fonte);
  res=fakeRes(); await handlers.conversar(pub({mensagem:'Onde o Mangá guarda os baloes?'}),res);
  assert.strictEqual(res.corpo.pedacos_usados.length,0); console.log('OK 6 so_pai nao vaza pro publico');
  res=fakeRes(); await handlers.conversar(pai({mensagem:'Guarda isso: o oficial prefere um passo por vez e texto pronto pra copiar no Poco.'}),res);
  assert.strictEqual(res.corpo.aprendizado.tipo,'ensinamento'); console.log('OK 7 aprende na conversa');
  res=fakeRes(); await handlers.listarDocumentos(pai({}),res);
  assert.strictEqual(res.corpo.total,2); console.log('OK 8 lista documentos');
  // NOVO (30/12/2026): RAG sem virar relatorio/tabela corporativa.
  const {montarPrompt,FORMA_DA_RESPOSTA}=require('../lib/diamante-black-alma');
  const prompt=montarPrompt({personalidadeAtual:'(pers)',pedacos:[{titulo:'Oficial',ordem:1,texto:'carpinteiro em Muritiba',fonte:'textao',data:'30/12',nivel:'so_pai'}]});
  assert.ok(prompt.includes('sem tabela')); assert.ok(prompt.trimEnd().endsWith(FORMA_DA_RESPOSTA.trimEnd().split('\n').pop()));
  assert.ok(prompt.indexOf('FORMA DA RESPOSTA')>prompt.indexOf('CONTEUDO GUARDADO'));
  console.log('OK 9 forma descolada no fim do prompt, sem relatorio');
  // NOVO (30/12/2026, ordem do dono): SEM teto de caracteres.
  // Livro simulado >400 mil caracteres e >500 pedacos, com a
  // palavra unica bem no fim: entra inteiro e a busca acha o fim.
  const capitulo=('O conde atravessou os Carpatos durante a noite escura e fria. '.repeat(30))+'\n\n';
  const livro=capitulo.repeat(260)+'No fim do livro aparece a palavra zumbidourado guardada.';
  assert.ok(livro.length>400000, livro.length);
  res=fakeRes(); await handlers.alimentar(pai({titulo:'Livro inteiro teste',texto:livro,etiquetas:['livro']}),res);
  assert.strictEqual(res.statusCode,201,JSON.stringify(res.corpo).slice(0,200));
  assert.ok(res.corpo.documento.pedacos>500, res.corpo.documento.pedacos);
  assert.ok(res.corpo.documento.caracteres>400000); // limpeza de espacos, nao corte
  assert.strictEqual(res.corpo.truncado,false);
  console.log('OK 10 sem teto:',livro.length,'caracteres,',res.corpo.documento.pedacos,'pedacos, sem corte');
  res=fakeRes(); await handlers.conversar(pai({mensagem:'O que aparece zumbidourado no fim?'}),res);
  assert.ok(res.corpo.pedacos_usados.length>=1); assert.ok(res.corpo.resposta.includes('zumbidourado'));
  console.log('OK 11 busca acha o fim do livro (alem de 1000 pedacos na colecao)');
  // Envio em fatias: iniciar -> partes -> finalizar, fora de ordem falha.
  res=fakeRes(); await handlers.alimentarIniciar(pai({titulo:'Fatias teste',nome:'fatias.txt',tipo:'text/plain',etiquetas:['fatias']}),res);
  assert.strictEqual(res.statusCode,201); const up=res.corpo.upload_id;
  const conteudo=Buffer.from('Primeira fatia do livro. '.repeat(2000)+'Segunda fatia com marcadordofim aqui.','utf8');
  const meio=Math.floor(conteudo.length/2);
  let r2=fakeRes(); await handlers.alimentarParte(pai({upload_id:up,ordem:1,base64:conteudo.subarray(meio).toString('base64')}),r2);
  assert.strictEqual(r2.statusCode,409); console.log('OK 12 fatia fora de ordem recusada sem cortar');
  r2=fakeRes(); await handlers.alimentarParte(pai({upload_id:up,ordem:0,base64:conteudo.subarray(0,meio).toString('base64')}),r2);
  assert.strictEqual(r2.statusCode,200);
  r2=fakeRes(); await handlers.alimentarParte(pai({upload_id:up,ordem:1,base64:conteudo.subarray(meio).toString('base64')}),r2);
  assert.strictEqual(r2.statusCode,200);
  r2=fakeRes(); await handlers.alimentarFinalizar(pai({upload_id:up}),r2);
  assert.strictEqual(r2.statusCode,201,JSON.stringify(r2.corpo).slice(0,200));
  assert.strictEqual(r2.corpo.truncado,false);
  console.log('OK 13 envio em fatias guardou inteiro:',r2.corpo.documento.pedacos,'pedacos');
  console.log('FASE3 13/13');
}
main().catch(e=>{console.error(e);process.exit(1);});
