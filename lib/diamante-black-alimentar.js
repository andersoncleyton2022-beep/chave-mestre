'use strict';
// NOVO Fase 3 (30/12/2026, aprovado pelo dono): desdobrar conteudo
// grande (PDF/TXT/textao) em pedacos com fonte para o MongoDB.
// Sem dependencia nova: TXT/MD/JSON/CSV direto; PDF com texto usando
// zlib do Node nos streams FlateDecode (Tj/TJ). PDF escaneado sem
// texto falha honesto, nunca inventa conteudo.
const zlib = require('zlib');
// NOVO (30/12/2026, ordem do dono): SEM teto de caracteres e sem
// teto de pedacos — livro inteiro entra, nada e cortado. O que fica
// e so protecao de memoria do Render: envio em fatias, corte em
// gerador (um pedaco por vez) e gravacao em lotes no MongoDB.
// arquivoBytes/texto/pedacos ficam Infinity por compatibilidade.
const TETOS_ALIMENTAR = { arquivoBytes: Infinity, texto: Infinity, pedaco: 1200, sobreposicao: 150, pedacos: Infinity, lotePedacos: 100, parteBytes: 384*1024 };
function limparTexto(t){return String(t||'').replace(/\r\n?/g,'\n').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();}
// NOVO (30/12/2026): gerador — entrega um pedaco por vez, sem teto
// de quantidade e sem montar a lista inteira na memoria.
function* gerarPedacos(texto, {tamanho=TETOS_ALIMENTAR.pedaco, sobreposicao=TETOS_ALIMENTAR.sobreposicao}={}){
  const limpo=limparTexto(texto); if(!limpo) return;
  const paragrafos=limpo.split(/\n\n+/); let atual='';
  for(const p of paragrafos){
    if(p.length>tamanho){
      if(atual.trim()) yield atual.trim();
      atual='';
      let i=0;
      while(i<p.length){
        let fim=Math.min(i+tamanho,p.length);
        if(fim<p.length){ const corte=Math.max(p.lastIndexOf('. ',fim),p.lastIndexOf(' ',fim)); if(corte>i+tamanho*0.5) fim=corte+1; }
        const pedaco=p.slice(i,fim).trim(); if(pedaco) yield pedaco;
        if(fim>=p.length) break;
        i=Math.max(i+1,fim-sobreposicao);
      }
    } else if((atual+'\n\n'+p).length<=tamanho){ atual=atual?atual+'\n\n'+p:p; }
    else { if(atual.trim()) yield atual.trim(); atual=p; }
  }
  if(atual.trim()) yield atual.trim();
}
function cortarEmPedacos(texto, opcoes={}){
  return [...gerarPedacos(texto, opcoes)].filter(Boolean);
}
function desescaparPdf(s){
  return s.replace(/\\([nrtbf()\\])/g,(m,c)=>({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f','(':'(',')':')','\\':'\\'}[c]||c))
          .replace(/\\([0-7]{1,3})/g,(m,o)=>String.fromCharCode(parseInt(o,8)));
}
function textoDeStreamPdf(conteudo){
  const partes=[]; let m;
  const reTexto=/\((?:\\.|[^\\()])*\)\s*(?:Tj|'|")/g;
  while((m=reTexto.exec(conteudo))){ const dentro=m[0].slice(1,m[0].lastIndexOf(')')); partes.push(desescaparPdf(dentro)); }
  const reArray=/\[((?:\((?:\\.|[^\\()])*\)|-?\d+(?:\.\d+)?|\s)+)\]\s*TJ/g;
  while((m=reArray.exec(conteudo))){
    const pedacos=[]; const reStr=/\((?:\\.|[^\\()])*\)/g; let s;
    while((s=reStr.exec(m[1]))) pedacos.push(desescaparPdf(s[0].slice(1,-1)));
    if(pedacos.length) partes.push(pedacos.join(''));
  }
  // Quebras de linha do PDF viram espaco de paragrafo quando ha Td/T*.
  return partes.join(' ').replace(/\s+/g,' ').trim();
}
function extrairTextoPdf(buffer){
  const bruto=buffer.toString('latin1'); const textos=[];
  const reStream=/stream\r?\n([\s\S]*?)\r?\nendstream/g; let m;
  while((m=reStream.exec(bruto))){
    const dados=Buffer.from(m[1],'latin1');
    let conteudo=null;
    try{ conteudo=zlib.inflateSync(dados).toString('latin1'); }catch(e){ try{ conteudo=zlib.inflateRawSync(dados).toString('latin1'); }catch(e2){ conteudo=m[1]; } }
    const t=textoDeStreamPdf(conteudo); if(t) textos.push(t);
  }
  return limparTexto(textos.join('\n\n'));
}
// NOVO (30/12/2026): mesmo desdobrar, a partir do buffer ja montado
// no disco temporario pelo envio em fatias. Sem teto, sem corte.
function extrairTextoDeBuffer(buffer, {nome='', tipo=''}={}){
  if(!buffer || !buffer.length) throw new Error('Arquivo vazio ou ilegivel.');
  const nomeBaixo=String(nome).toLowerCase(); const tipoBaixo=String(tipo).toLowerCase();
  const ehPdf=nomeBaixo.endsWith('.pdf')||tipoBaixo.includes('pdf')||buffer.slice(0,4).toString()==='%PDF';
  if(ehPdf){
    const t=extrairTextoPdf(buffer);
    if(!t || t.length<20) throw new Error('Nao achei texto nesse PDF (pode ser escaneado/imagem). Nao vou inventar: manda TXT ou cola o texto.');
    return { texto:t, formato:'pdf' };
  }
  if(/\.(txt|md|json|csv|log)$/.test(nomeBaixo)||tipoBaixo.startsWith('text/')||tipoBaixo.includes('json')){
    const t=limparTexto(buffer.toString('utf8'));
    if(!t) throw new Error('Arquivo de texto vazio.');
    return { texto:t, formato:'texto' };
  }
  throw new Error('Formato nao aceito ainda: manda PDF, TXT, MD, JSON, CSV ou cola o textao.');
}
function extrairTexto({nome='', tipo='', texto='', base64=''}={}){
  if(texto && String(texto).trim()){
    // Sem teto de caracteres (ordem do dono, 30/12/2026).
    return { texto: limparTexto(texto), formato:'textao' };
  }
  if(!base64) throw new Error('Manda o arquivo ou cola o textao primeiro.');
  const buffer=Buffer.from(String(base64).replace(/^data:[^;]+;base64,/,''),'base64');
  if(!buffer.length) throw new Error('Arquivo vazio ou ilegivel.');
  // Sem teto de arquivo aqui: quem protege a memoria e o envio em
  // fatias (rotas /alimentar/iniciar|parte|finalizar) + disco temp.
  const nomeBaixo=String(nome).toLowerCase(); const tipoBaixo=String(tipo).toLowerCase();
  const ehPdf=nomeBaixo.endsWith('.pdf')||tipoBaixo.includes('pdf')||buffer.slice(0,4).toString()==='%PDF';
  if(ehPdf){
    const t=extrairTextoPdf(buffer);
    if(!t || t.length<20) throw new Error('Nao achei texto nesse PDF (pode ser escaneado/imagem). Nao vou inventar: manda TXT ou cola o texto.');
    return { texto:t, formato:'pdf' }; // livro inteiro, sem corte
  }
  if(/\.(txt|md|json|csv|log)$/.test(nomeBaixo)||tipoBaixo.startsWith('text/')||tipoBaixo.includes('json')){
    const t=limparTexto(buffer.toString('utf8'));
    if(!t) throw new Error('Arquivo de texto vazio.');
    return { texto:t, formato:'texto' }; // inteiro, sem corte
  }
  throw new Error('Formato nao aceito ainda: manda PDF, TXT, MD, JSON, CSV ou cola o textao.');
}
module.exports={TETOS_ALIMENTAR,limparTexto,cortarEmPedacos,gerarPedacos,extrairTextoPdf,extrairTexto,extrairTextoDeBuffer};
