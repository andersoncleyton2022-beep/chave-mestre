# 🔑 Chave Mestra

Gateway central de **APIs, IAs e URLs**. Você cadastra tudo num painel e seus outros sites/apps passam a chamar **só o hub**, com **uma única chave** (a Chave Mestra). As chaves reais ficam no servidor e nunca aparecem no front-end. Trocou uma chave? Troca num lugar só.

**O diferencial:** você não precisa saber como cada API funciona. Cole a URL (e a chave) e o hub **testa de verdade**, descobre sozinho o tipo, o jeito de enviar a chave (Bearer, header, parâmetro na URL…) e o modelo, e já cadastra. Dá para colar centenas de linhas de uma vez.

```
seu app ──(Chave Mestra)──▶ CHAVE MESTRA ──(chave real)──▶ Groq / Gemini / clima / imagens / ...
```

---

## 1. Rotas para os seus outros projetos

Sempre com a chave no header `x-master-key: <chave>` ou `Authorization: Bearer <chave>`.

| Rota | O que faz |
|---|---|
| `POST /v1/chat` | **Porta única** (AutoResponder/WhatsApp, outros projetos): `{ prompt }` (ou `mensagem`) → `{ ok, text, midias }`. A IA entende o pedido, chama a API cadastrada certa aqui dentro e o `text` já traz os links das mídias |
| `POST /v1/ai` | Só conversa com a IA (não chama as APIs cadastradas): `{ prompt, provider?, model?, system?, temperature?, max_tokens? }` → `{ ok, provider, model, text }` |
| `POST /v1/image` | `{ prompt, provider?, size?, model? }` → `{ ok, provider, url }` ou `{ ok, provider, base64, mime }` |
| `POST /v1/proxy` | `{ alias, path?, method?, body?, headers?, query? }` → `{ ok, status, ms, contentType, body }` |
| `GET /v1/registry` | Lista os itens (nome, tipo, URL, descrição). Chave só mascarada (`••••1234`) |
| `GET/HEAD /health` | `{ "status": "ok" }` (sem chave; use no UptimeRobot) |

**`provider`** pode ser: o apelido de um item, o nome de um **grupo** (o hub faz rodízio entre as chaves do grupo e pula as que deram erro/limite) ou um formato (`openai`, `gemini`, `anthropic`). Sem `provider`, usa `DEFAULT_AI_PROVIDER`; se falhar, tenta `FALLBACK_AI_PROVIDER`.

No `/v1/proxy`, `ok` é `true` quando a API de destino respondeu 2xx; `status` é o status dela. O HTTP do hub é 200 mesmo se a API de destino devolver 404, e só vira erro (401, 404, 502...) quando o problema é do próprio hub.

### Exemplos (de outro projeto)

```js
const HUB = "https://SEU-APP.onrender.com";
const KEY = "SUA_CHAVE_MESTRA"; // veja a seção Segurança antes de pôr isso num site público
const h = { "Content-Type": "application/json", "x-master-key": KEY };

// IA de texto
const ai = await fetch(HUB + "/v1/ai", { method: "POST", headers: h,
  body: JSON.stringify({ prompt: "Explique o que é um proxy em 2 frases.", provider: "groq" }) }).then(r => r.json());
console.log(ai.text);

// IA de imagem
const img = await fetch(HUB + "/v1/image", { method: "POST", headers: h,
  body: JSON.stringify({ prompt: "um gato astronauta", size: "1024x1024" }) }).then(r => r.json());
console.log(img.url || "data:" + img.mime + ";base64," + img.base64);

// Qualquer API cadastrada (a chave real é injetada no servidor)
const clima = await fetch(HUB + "/v1/proxy", { method: "POST", headers: h,
  body: JSON.stringify({ alias: "clima", path: "/forecast", query: { latitude: -12.6, longitude: -38.9, current: "temperature_2m" } }) }).then(r => r.json());
console.log(clima.status, clima.body);
```

---

## 2. O painel (`/`)

Entre com a Chave Mestra (ela fica só na aba do navegador).

- **Itens**: lista com busca, **Testar conexão** (status + tempo), editar, excluir. Ao editar, deixar a chave vazia mantém a atual.
- **Auto**: cole URL (+ chave). O hub tenta, nesta ordem: Gemini e Anthropic (hosts conhecidos), APIs estilo OpenAI (`/models`, serve para Groq, OpenRouter, Cerebras, Together, Mistral, DeepSeek…), e para o resto testa URL pública e **12 jeitos comuns de enviar a chave** (Bearer, `x-api-key`, `api-key`, `?key=`, `?api_key=`, `?appid=`…). Se a chave vier colada dentro da URL (`?appid=abc`), ele a tira de lá e guarda no campo certo. URLs de imagem com `{prompt}` também funcionam (ex.: `https://servico.com/prompt/{prompt}?width={w}&height={h}`).
- **Em massa**: uma linha por item, `URL CHAVE` (a chave pode vir antes ou depois). Duplicados são pulados e linhas ruins aparecem com o motivo. Feito para colar milhares aos poucos.
- **Chat IA**: assistente simples usando a própria `/v1/ai`; conhece os apelidos cadastrados (nunca as chaves).
- **Backup**: situação da persistência, exportar e importar o registro.

---

## 3. Persistência (leia isto!)

O plano grátis do Render **não tem disco permanente**. O hub guarda o registro em camadas:

| Camada | Para quê | Dura? |
|---|---|---|
| **MongoDB** (`MONGODB_URI`) | **Recomendado**, principalmente com muitos itens | ✅ Permanente |
| **`REGISTRY_JSON`** | Cole o JSON do botão "Exportar" | ✅ Permanente (tem limite de tamanho; com milhares de itens use MongoDB) |
| Arquivo `data/registry.json` | Rascunho de edição | ❌ Some a cada deploy/reinício |

- **Com MongoDB:** tudo que você cadastrar no painel fica salvo na hora. Se o banco estiver vazio e houver `REGISTRY_JSON`, ele é usado como semente.
- **Só com `REGISTRY_JSON`:** o que você cadastrar no painel vale até reiniciar. Exporte, copie o JSON e cole na variável `REGISTRY_JSON` no Render.
- As chaves são gravadas **criptografadas** (AES-256-GCM) no banco/arquivo, usando `ENCRYPTION_KEY` (ou a `MASTER_KEY`). Se um dia trocar a `MASTER_KEY`, defina `ENCRYPTION_KEY` com o valor antigo.
- O **export** traz as chaves em **texto puro** (é o que o `REGISTRY_JSON` precisa). Guarde com cuidado e nunca suba para o GitHub.

**MongoDB grátis (Atlas), pelo celular:** crie conta em mongodb.com/atlas → cluster gratuito (M0) → *Database Access*: crie usuário e senha → *Network Access*: permita `0.0.0.0/0` → *Connect → Drivers*: copie a string `mongodb+srv://...` e cole em `MONGODB_URI` no Render.

---

## 4. Deploy no Render grátis (pelo celular)

1. **GitHub:** crie um repositório (privado é melhor). Suba os arquivos do ZIP mantendo as pastas. No navegador do celular: *Add file → Create new file*, digite `lib/.gitkeep` (isso cria a pasta), *Commit*; repita para `routes/`, `middleware/` e `public/`. Depois entre em cada pasta e use *Add file → Upload files* para enviar os arquivos dela. Os arquivos da raiz (`server.js`, `package.json`, `README.md`, `.env.example`, `.gitignore`, `render.yaml`) sobem no *Upload files* da raiz. **Nunca suba um `.env` com chaves reais.**
2. **Render:** em render.com → *New → Web Service* → conecte o repositório.
   - Runtime: **Node** · Build Command: `npm install` · Start Command: `npm start` · Plano: **Free**
   - Health Check Path: `/health`
3. **Environment:** adicione `MASTER_KEY` (**mínimo 16 caracteres**, algo longo e aleatório) e, se for usar, `MONGODB_URI`. As demais estão na tabela abaixo.
4. *Create Web Service*. Quando ficar "Live", abra `https://SEU-APP.onrender.com`, entre com a Chave Mestra e use a aba **Auto**.
5. **Manter acordado:** no UptimeRobot crie um monitor HTTP(s) para `https://SEU-APP.onrender.com/health` a cada 5 minutos. (Sem isso o plano grátis "dorme" e o primeiro pedido demora.)

Se a `MASTER_KEY` estiver ausente ou curta, o serviço se recusa a iniciar e o log mostra o motivo.

### Variáveis de ambiente

| Variável | Obrigatória | Para quê |
|---|---|---|
| `MASTER_KEY` | **Sim** | Chave Mestra (≥ 16 caracteres) |
| `CLIENT_KEYS` | Não | Chaves-filhas (vírgula) que só acessam `/v1`, nunca o painel |
| `MONGODB_URI` / `MONGODB_DB` | Não | Persistência permanente (recomendada) / nome do banco (`chave_mestra`) |
| `REGISTRY_JSON` | Não | Registro permanente colado (ou semente do MongoDB) |
| `ENCRYPTION_KEY` | Não | Senha da criptografia das chaves guardadas (padrão: `MASTER_KEY`) |
| `DEFAULT_AI_PROVIDER` | Não | Apelido/grupo usado quando o pedido não traz `provider` |
| `FALLBACK_AI_PROVIDER` | Não | Reservas (vírgula) tentadas se o principal falhar |
| `DEFAULT_IMAGE_PROVIDER` | Não | Padrão para `/v1/image` |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` | Não | Cria o item `env-openai` |
| `GROQ_API_KEY`, `GROQ_MODEL` | Não | Cria o item `env-groq` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Não | Cria o item `env-gemini` |
| `OPENAI_COMPAT_BASE_URL`, `OPENAI_COMPAT_API_KEY`, `OPENAI_COMPAT_MODEL` | Não | Qualquer serviço compatível com OpenAI → `env-compat` |
| `IMAGE_API_URL`, `IMAGE_API_KEY`, `IMAGE_API_MODEL`, `IMAGE_API_FORMAT` | Não | IA de imagem → `env-imagem` (formato `openai` ou `raw`) |
| `CORS_ORIGINS` | Não | Sites que podem chamar `/v1` pelo navegador (vírgula). Padrão `*` |
| `BODY_LIMIT` / `ADMIN_BODY_LIMIT` | Não | Tamanho máximo do corpo (`256kb` / `10mb`) |
| `TIMEOUT_MS` | Não | Tempo máximo das chamadas externas (25000) |
| `RATE_LIMIT_MAX` / `RATE_LIMIT_WINDOW_MS` | Não | Pedidos por IP por janela (120 / 60000) |
| `MAX_ATTEMPTS` | Não | Quantos itens do grupo tentar antes de desistir (5) |

Itens `env-...` são somente leitura no painel (mude no Render). Os valores de modelo no `.env.example` são só lembretes: coloque o modelo atual de cada serviço.

---

## 5. Segurança (o que ele faz e o que você precisa saber)

- Comparação da chave **timing-safe**; erro 401 em JSON; depois de 10 chaves erradas seguidas o IP fica bloqueado por 5 minutos.
- **Proxy só para itens cadastrados** (ninguém manda URL livre). Bloqueia localhost, IPs privados/internos e endereços que resolvem para eles, também nos redirecionamentos. Só `http`/`https`.
- Timeouts, limite de tamanho (corpo e resposta), limite de pedidos por IP e erros sempre em JSON em português.
- O painel só mostra chaves mascaradas (últimos 4 caracteres).

**⚠ Atenção importante:** se um **site público (front-end)** chamar o hub direto do navegador, a Chave Mestra aparece no código dele — quem ler o código passa a ter acesso ao hub. Duas formas de reduzir o risco:
1. Chame o hub a partir de um **backend** seu (a chave fica no servidor).
2. Nos front-ends use uma **chave-filha** (`CLIENT_KEYS`): ela só acessa `/v1`, nunca o painel, e se vazar você apaga só ela. Restrinja também `CORS_ORIGINS` aos seus domínios.

Use no hub apenas chaves **suas** ou de serviços que permitem o uso que você está fazendo.

---

## 6. Limitações conhecidas

- A auto-detecção testa com **GET**. APIs que só aceitam POST não conseguem ser verificadas sozinhas: o painel mostra a sugestão e você pode usar "Salvar mesmo assim".
- IA de imagem pelo Gemini não é suportada nativamente (use um serviço compatível com OpenAI ou o formato `raw`).
- A proteção SSRF é básica (resolve o DNS antes de chamar; não cobre todos os ataques de "DNS rebinding").
- Respostas de proxy ficam limitadas a 5 MB (configure `MAX_RESPONSE_BYTES`).
- Sem MongoDB nem `REGISTRY_JSON`, o painel avisa que os cadastros se perdem ao reiniciar.

## 7. Rodar local (opcional)

```
npm install
MASTER_KEY="uma-chave-bem-longa-123" npm start
```
