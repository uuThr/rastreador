# rastreador

Um STATSports caseiro: um **M5Stack StickS3** preso no tornozelo grava acelerômetro + giroscópio a ~45 Hz
e o site (aberto no iPhone pelo **Bluefy**, que tem Web Bluetooth) mostra ao vivo, baixa as gravações e
analisa tudo no navegador. Com o Supabase configurado, cada atividade e o arquivo bruto também vão pra nuvem.

```
public/            site estático (sem build, sem framework)
  index.html       páginas: Atividades · Ao vivo · Detalhe
  style.css
  analysis.js      analyze() e utilitários do .r4 — puro, roda no navegador e no Node
  store.js         IndexedDB local (offline-first)
  ble.js           Web Bluetooth (Nordic UART)
  cloud.js         Supabase: login por e-mail e senha, envio/baixa, fila offline
  share.js         card da atividade pra postar (Story/Feed, fundo escuro ou transparente)
lib/report.js      texto/JSON do link de leitura (/s/<chave>)
  app.js           tela, protocolo com o Stick, histórico
server.js          Express: serve public/, /config.js e /vendor/supabase.js
supabase/migrations/  tabelas, RLS e bucket
firmware/          código do Stick (MicroPython / UIFlow 2.0)
test/              testes de analyze() com .r4 sintético + servidor
```

## Rodar local

```bash
npm install
```

```bash
SUPABASE_URL=https://xxxx.supabase.co SUPABASE_ANON_KEY=eyJ... npm start
```

Abre em `http://localhost:3000`. Sem as variáveis, o site funciona só local (como no GitHub Pages).
Web Bluetooth exige HTTPS fora do `localhost`.

```bash
npm test
```

## Deploy

### 1. Supabase

1. Crie o projeto.
2. Rode as migrations de `supabase/migrations/`, em ordem (SQL Editor → colar → Run, ou `supabase db push` com a CLI):
   - `20261215000000_init.sql`: `sessions`, `profile`, o bucket privado `raw` e as políticas RLS (cada um só vê o que é seu);
   - `20261227000000_weight.sql`: peso (calorias). Sem ela o site funciona, só não guarda o peso na nuvem;
   - `20261228000000_share_link.sql`: link de leitura (chave no perfil + função `shared_activities`, que devolve só as colunas
     permitidas, sem o trajeto do GPS).
3. **Login por e-mail e senha.** Em *Authentication → Sign In / Providers → Email*, desligue **Confirm email**
   pra não precisar abrir link nenhum: a conta é criada e já entra direto no Bluefy.
   (Se deixar ligado, o Supabase manda um link de confirmação uma vez; depois de clicar, é só tocar em *Entrar*.)
4. Em *Project Settings → API*, copie a **Project URL** e a chave **anon / publishable**.
   **Nunca** use a `service_role` no site.

### 2. Railway

1. *New Project → Deploy from GitHub repo →* `uuThr/rastreador`, branch `main`. Cada push na `main` faz deploy.
2. Em *Variables*, crie `SUPABASE_URL` e `SUPABASE_ANON_KEY`.
3. Em *Settings → Networking*, gere o domínio `*.up.railway.app` (HTTPS). É ele que se abre no Bluefy.

O Railway detecta o Node pelo `package.json` e roda `npm start`; `railway.json` define o healthcheck em `/healthz`.
Depois que estiver no ar, dá pra desligar o GitHub Pages.

## Como os dados fluem

- **Login.** E-mail e senha, uma vez por aparelho: a sessão fica salva no Bluefy.
- **Offline-first.** Tudo é gravado primeiro no IndexedDB do celular (`rastreador` / store `s`). O Stick só recebe
  `D<nome>` (apagar) depois que o arquivo está salvo no IndexedDB.
- **Nuvem.** Logado, cada atividade nova sobe: o bruto vai pro bucket `raw` (`{user_id}/{início unix}-{arquivo}.r4`)
  e a análise pra tabela `sessions` (única por `user_id + started_at + mode`, então reenviar não duplica).
  Sem internet, fica pendente e sobe sozinho quando a conexão volta (evento `online`, ao reabrir o app e a cada minuto).
- **Lista mesclada.** Atividades que só existem na nuvem (de outro aparelho, ou depois de limpar o celular) aparecem
  com “só na nuvem”; o detalhe vem das métricas e o bruto é baixado só quando precisa.
- **Reprocessar.** No detalhe, *Reprocessar do bruto* roda `analyze()` de novo (útil quando o algoritmo melhorar)
  e sobe o resultado. O GPS salvo é mantido.
- **Stick + ao vivo.** Quando uma corrida longa encheu a memória do Stick, a sincronização junta o arquivo do Stick com
  os blocos recebidos ao vivo e apaga a versão `live-…` — no celular e na nuvem.
- **Calibração da passada** (`calib`) fica na tabela `profile`; vale a mais recente entre celular e nuvem.
- **Apagar** uma atividade apaga também na nuvem (a operação fica numa fila se estiver offline).

## Protocolo Bluetooth (Nordic UART)

Nome anunciado `rastreador`. Serviço `6E400001-B5A3-F393-E0A9-E50E24DCCA9E`, RX (site→Stick, write) `6E400002-…`,
TX (Stick→site, notify) `6E400003-…`. MTU pedido 247.

**Site → Stick** (texto): `T<epoch>` acerta o relógio · `M<0|1>` modo (0 futebol, 1 corrida) · `R` grava · `P` para ·
`L` lista · `G<nome>,<offset>` envia a partir do offset · `D<nome>` apaga · `X` cancela envio.

**Stick → site** (binário little-endian, 1º byte = tipo):

- `S` status a cada 1 s: `<BBHHHHHHBB` = estado (0 pronto, 1 gravando, 2 acabou de salvar), modo, segundos, passos,
  cadência, intensidade×1000, maior aceleração×100, piques, bateria % (255 = desconhecida), flags (bit0 = memória cheia).
- `F` + uint32 tamanho + nome · `E` + uint32 KB livres (fim da lista).
- `B` + uint32 offset + dados · `Z` + uint32 posição final + nome (fim do envio).
- `K<nome>` apagado · `N<nome>` não achado.
- `R` + uint16 índice do bloco + uint8 parte + uint8 última + dados — bruto ao vivo (só corrida), forma blocos de 409 bytes.

## Formato `.r4`

- Cabeçalho de 12 bytes: `"RUN4"` + `<BBBBI` = versão 4, modo, taxa (45), bits (12), início unix (0 se o relógio não foi acertado).
- Blocos de **409 bytes**: uint32 ms desde o início + 45 amostras × 9 bytes.
- Amostra: 6 valores de 12 bits com sinal, em pares de 3 bytes (`b0 = x & 0xFF`, `b1 = (x >> 8 & 0xF) | (y & 0xF) << 4`,
  `b2 = y >> 4`), na ordem (ax, ay) (az, gx) (gy, gz). Aceleração: valor/128 = g (±16 g). Giroscópio: valor = °/s.
- ~409 B/s → ~66 min nos ~1,6 MB livres do Stick.

## Análise (`analyze`)

Intensidade por segundo (média de ||a|−1|) com zonas Parado <0,12 · Caminhando <0,30 · Trote <0,60 · Corrida <1,00 · Pique ≥1,0;
passadas por pico do giroscópio da canela (>150 °/s, ≥0,38 s entre picos, pico ≥55% da mediana recente);
passada `0,5 + 0,0035×pico` (0,8–4,5 m) × `calib`; distância, velocidade máx. (3 s), piques (≥1,0 por ≥2 s), recuperação,
mudanças de direção, saltos, chutes, carga, 1º × 2º tempo. Na corrida, o GPS do celular dá distância/pace/parciais e
recalibra `calib` (0,6×antigo + 0,4×novo).
