'use strict';
// NOVO Fase 3 (30/12/2026, aprovado pelo dono): desdobrar conteudo
// grande (PDF/TXT/textao) em pedacos com fonte para o MongoDB.
// Sem dependencia nova: TXT/MD/JSON/CSV direto; PDF com texto usando
// zlib do Node nos streams FlateDecode (Tj/TJ). PDF escaneado sem
// texto falha honesto, nunca inventa conteudo.
const zlib = require('zlib');
const TETOS_ALIMENTAR = { arquivoBytes: 5*1024*1024, texto: 400000, pedaco: 1200, sobreposicao: 150, pedacos: 500 };
function limparTexto(t){return String(t||'').replace(/\r\n?/g,'\n').replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();}
function cortarEmPedacos(texto, {tamanho=TETOS_ALIMENTAR.pedaco, sobreposicao=TETOS_ALIMENTAR.sobreposicao}={}){
  const limpo=limparTexto(texto); if(!limpo) return [];
  const paragrafos=limpo.split(/\n\n+/); const pedacos=[]; let atual='';
  const empurrar=()=>{ if(atual.trim()) pedacos.push(atual.trim()); };
  for(const p of paragrafos){
    if(p.length>tamanho){
      empurrar(); atual='';
      let i=0;
      while(i<p.length){
        let fim=Math.min(i+tamanho,p.length);
        if(fim<p.length){ const corte=Math.max(p.lastIndexOf('. ',fim),p.lastIndexOf(' ',fim)); if(corte>i+tamanho*0.5) fim=corte+1; }
        pedacos.push(p.slice(i,fim).trim());
        if(fim>=p.length) break;
        i=Math.max(i+1,fim-sobreposicao);
      }
    } else if((atual+'\n\n'+p).length<=tamanho){ atual=atual?atual+'\n\n'+p:p; }
    else { empurrar(); atual=p; }
    if(pedacos.length>=TETOS_ALIMENTAR.pedacos) break;
  }
  empurrar();
  return pedacos.slice(0,TETOS_ALIMENTAR.pedacos).filter(Boolean);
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
function extrairTexto({nome='', tipo='', texto='', base64=''}={}){
  if(texto && String(texto).trim()){
    if(String(texto).length>TETOS_ALIMENTAR.texto) throw new Error('Textao maior que '+TETOS_ALIMENTAR.texto+' caracteres. Divide em partes.');
    return { texto: limparTexto(texto), formato:'textao' };
  }
  if(!base64) throw new Error('Manda o arquivo ou cola o textao primeiro.');
  const buffer=Buffer.from(String(base64).replace(/^data:[^;]+;base64,/,''),'base64');
  if(!buffer.length) throw new Error('Arquivo vazio ou ilegivel.');
  if(buffer.length>TETOS_ALIMENTAR.arquivoBytes) throw new Error('Arquivo maior que 5 MB. Divide ou manda em partes.');
  const nomeBaixo=String(nome).toLowerCase(); const tipoBaixo=String(tipo).toLowerCase();
  const ehPdf=nomeBaixo.endsWith('.pdf')||tipoBaixo.includes('pdf')||buffer.slice(0,4).toString()==='%PDF';
  if(ehPdf){
    const t=extrairTextoPdf(buffer);
    if(!t || t.length<20) throw new Error('Nao achei texto nesse PDF (pode ser escaneado/imagem). Nao vou inventar: manda TXT ou cola o texto.');
    return { texto:t.slice(0,TETOS_ALIMENTAR.texto), formato:'pdf' };
  }
  if(/\.(txt|md|json|csv|log)$/.test(nomeBaixo)||tipoBaixo.startsWith('text/')||tipoBaixo.includes('json')){
    const t=limparTexto(buffer.toString('utf8'));
    if(!t) throw new Error('Arquivo de texto vazio.');
    return { texto:t.slice(0,TETOS_ALIMENTAR.texto), formato:'texto' };
  }
  throw new Error('Formato nao aceito ainda: manda PDF, TXT, MD, JSON, CSV ou cola o textao.');
}
module.exports={TETOS_ALIMENTAR,limparTexto,cortarEmPedacos,extrairTextoPdf,extrairTexto};
