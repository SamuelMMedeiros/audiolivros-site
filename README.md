# Audiolivros — site

Biblioteca pessoal e privada de audiolivros, completa e igual ao app Android:
importar EPUB/PDF/TXT/MD/HTML, busca automática de metadados com confirmação
antes de salvar (sempre), ouvir só com a voz do navegador (speechSynthesis
pt-BR, decisão de 01/01/2027: sem voz neural, sem download de modelo e sem
preparar áudio), prateleiras, busca com filtros,
marcadores com nota, leitura acompanhada com destaque por frase
(toque/toque longo numa frase ou "Escolher ponto" para ler a partir
dali, com o ponto capítulo/frase gravado no livro), seções fora da
história identificadas e puláveis com aviso (abaixo),
timer de sono, velocidade, ajustes completos, conta própria com
estatísticas registradas nela, backup opcional no Google Drive
(só o livro) e backup em JSON. HTML/CSS/JS puro, sem framework e sem build.
Nenhum nome do dono aparece no site.

## Estrutura

```
index.html          casca: login, navegação, mini-player, player
css/styles.css      Material 3 Expressive (índigo/violeta claro/escuro)
js/app.js           interface: biblioteca, busca, vozes, ajustes, importar, player
js/data.js          IndexedDB (livros, capítulos, marcadores, cache) + ajustes
js/importer.js      leitura de EPUB/PDF/TXT/MD/HTML e busca de metadados
js/secoes.js        classificação pura de seções fora da história (testável)
js/player.js        narração (Web Speech + neural), vozes, timer de sono
js/catalogo-vozes.js catálogo de 14 vozes + filtro puro (busca/chips/favoritas)
js/tts-piper.js     vozes Piper (4 das 13): download sob demanda (OPFS)
js/amostras-novas.js amostras Kokoro/expressivas (18 MP3 em base64, sob demanda)
js/amostras-vozes.js amostras Piper (4 MP3 em base64, sob demanda)
js/tts-worker.js    motor Piper/ONNX em Web Worker (texto não sai do aparelho)
js/config-conta.js  configuração pública de conta/Drive (sem segredos)
js/conta.js         conta (e-mail/senha + Google) e estatísticas na conta
js/drive.js         backup opcional no Drive, só o livro (escopo drive.file)
supabase/schema.sql tabelas audiolivros_* com RLS (rodar no SQL Editor)
netlify.toml        publicação + cache curto em CSS/JS/HTML + CSP
```

Assets são versionados no endereço (`?v=3`) e o `netlify.toml` manda
`max-age=0, must-revalidate` em HTML/CSS/JS — o celular nunca pega HTML novo
com CSS antigo. Ao publicar uma versão nova, suba o `?v=` no `index.html`.

## Seções fora da história (créditos, sumário, prefácio…)

Na importação (EPUB/PDF/TXT/MD/HTML) cada capítulo/seção é
classificado combinando sinais — `epub:type`/landmarks/guide do
EPUB, título, conteúdo (©/ISBN, lista com páginas, notas numeradas…)
e posição no livro (posição nunca decide sozinha; nenhum sinal
sozinho autoriza pular). A confiança decide, de forma conservadora:
**≥ 85%** sugere pular, **60–84%** pergunta, **< 60%** reproduz.
Prólogo, epílogo, capítulo numerado e o desconhecido **sempre**
reproduzem.

A revisão de importação mostra cada seção com categoria e
confiança e deixa escolher **Ouvir tudo** ou **Recomendada**
(≥ 85% pula, 60–84% ouve), trocável seção a seção. Na leitura,
seção pulada nunca é silêncio: avisa (banner no player/toast),
oferece "ouvir mesmo assim" e continua navegável na lista de
capítulos (detalhe do livro e botão Capítulos do player), onde a
escolha pular/ouvir pode ser trocada — e fica lembrada por livro
(`modoSecoes`/`secoesEscolhas`, também no backup JSON). Livro
importado antes deste recurso pergunta na primeira vez. Nada é
apagado: pular é só não narrar na passagem automática; tocar na
seção sempre ouve.

Testes: `../audiolivros-testes/secoes.test.mjs` (unitários,
`node --test`), `harness-secoes.mjs` (player em VM) e
`headless-secoes.mjs` (Chromium mobile/desktop).

## Publicar (Netlify + GitHub)

1. Suba esta pasta para um repositório no GitHub.
2. No Netlify: **Add new site → Import an existing project**, escolha o repo.
   Build command: vazio. Publish directory: `.` (já está no `netlify.toml`).
3. Pronto: cada push publica de novo. Custo **R$ 0** no plano gratuito
   (site estático, sem servidor e sem banco remoto — os dados ficam no
   navegador de quem usa, via IndexedDB/localStorage).

Também funciona em qualquer hospedagem estática (GitHub Pages, etc.), mas o
login Google exige HTTPS e a origem cadastrada (abaixo).

## Conta, vozes neurais e backup no Drive

- **Catálogo de vozes (14, com filtro)**: busca por nome + chips
  combináveis (Todas/Femininas/Masculinas/Leves offline/Expressivas/
  Baixadas/Favoritas, com contagem), filtro e favoritas salvos.
  Piper (Cadu, Faber, Jeff Leve e Edresson Direto) já baixa e narra
  no aparelho: download só quando a pessoa pede (primeira vez
  ≈ 93 MB: voz 63 MB + motor 30 MB; Wi-Fi recomendado), guardado no
  aparelho (OPFS) e apagável; a narração roda num Web Worker e o
  texto não sai do aparelho. Kokoro (Dora Clara — a voz padrão —,
  Alex Narrador, Contador Grave, mistura Dora + Alex e Dora
  Personalizada) narra no aparelho com um download compartilhado
  (≈ 124 MB com o motor; WebGPU quando o aparelho tem, senão WASM;
  fonemização pt-BR eSpeak; modelo em fluxo direto para o OPFS).
  As vozes do navegador (Google/Microsoft) só aparecem como reserva
  quando o catálogo não roda no aparelho. Expressivas (Sofia,
  Nicolau, Rafael Cinematográfico, Marina Expressiva e Rafael
  Expressivo) são só amostra por enquanto — sem botão falso.
  Marina Noturna saiu do catálogo em 30/12/2026 (sotaque fora do
  pt-BR); volta só regenerada e aprovada.
  Amostras reais em `js/amostras-novas.js` (18 MP3 em base64,
  carregado sob demanda só ao abrir a tela de Vozes; Dora com
  estilos calma/animada/suspense e diálogo com Alex; Sofia com
  diálogo com Nicolau; nenhuma expressiva finge estilos distintos).
  Licenças: Cadu e Jeff CC0; Faber CC0 sobre base Hi-Fi TTS
  (leitora Cori Samuel, NVIDIA) CC BY 4.0; Edresson a partir do
  TTS-Portuguese-Corpus CC BY 4.0 (modelos treinados/adaptados
  dessas bases; créditos completos na tela de Vozes);
  ONNX Runtime MIT; fonemizador/eSpeak NG GPL-3.0-or-later;
  Kokoro Apache-2.0; Qwen3-TTS VoiceDesign Apache-2.0;
  VoxCPM2 Apache-2.0.
  Todas sintéticas, nenhum clone.
- **Conta própria**: criar conta e entrar com e-mail/senha, Continuar
  com Google, sair e recuperar senha. Backend Supabase (Auth +
  Postgres com RLS, tabelas `audiolivros_*` em `supabase/schema.sql`);
  logado, as estatísticas de audição ficam registradas na conta
  (mescla pelo maior valor de cada dia, sem dobrar). Sem conta, tudo
  continua local.
- **Backup no Drive (opcional)**: conectar com permissão mínima
  (`drive.file`), escolher a pasta e guardar nela **só o arquivo
  original do livro**. Estatísticas, marcadores, progresso, áudio e
  texto extraído nunca sobem. Restaurar baixa o original e importa de
  novo. O arquivo original é guardado no aparelho desde a importação;
  livro antigo pode anexar o original na página dele.
- **Ativação**: `js/config-conta.js` guarda só valores públicos e os
  interruptores `conta.ativo`/`drive.ativo`. Eles só viram `true`
  depois da configuração externa conferida (schema rodado, URLs de
  retorno liberadas, provedor Google autorizado; APIs Drive/Picker,
  escopo `drive.file` e chave restrita do Picker). Desligado, a
  interface rotula honestamente e nenhum botão finge funcionar.
  Segredo (service_role, client secret) nunca entra no repo/site.

## Privacidade e limites de API

- Uso **pessoal e privado**. Livros, capítulos, marcadores e ajustes ficam no
  aparelho (IndexedDB/localStorage).
- **Backup**: o JSON exportado contém o **texto completo dos livros, sem
  criptografia** — guarde num lugar seguro. Ele **não leva os dados da
  conta** (nome, e-mail, foto nem expiração da sessão vão em
  `configuracoes`). Importar restaura os ajustes (mantendo a conta
  atual), **adiciona** os livros (importar o mesmo backup de novo
  duplica) e mescla as estatísticas pelo maior valor de cada dia, sem
  dobrar o tempo ouvido.
- Ao importar, a busca de metadados é **automática**: só **título, autor
  ou ISBN** saem do aparelho para buscar capa/sinopse, e você **confirma
  sempre antes de salvar**, mesmo com resultado único (a confirmação é
  para salvar, não para buscar). O **cache de metadados** guarda o
  candidato encontrado, **incluindo a URL da capa dele** — mas essa URL
  **não é exibida como hotlink**: a capa só é baixada depois que você
  seleciona o resultado, vira arquivo local validado (host conhecido,
  tipo, tamanho e magic bytes) e o livro salvo não guarda URL remota
  (falhou, fica a capa do arquivo ou o placeholder). Registro antigo ou
  de backup com `capaUrl` remota também **não é exibido**: fica o
  placeholder até existir capa local.
- Metadados usam APIs gratuitas sem chave: **BrasilAPI** (ISBN) e
  **Open Library** (busca e capas). Limites práticos: fila serial com
  espaçamento de 1,1s entre chamadas (capa incluída), timeout de 10s
  cobrindo a resposta inteira e até 2 novas tentativas com espera
  crescente em 429/403/5xx/rede. Cache positivo é permanente; cache
  negativo (30 dias) só quando a fonte confirma que não achou
  (404/400/lista vazia) — erro transitório nunca envenena o cache.
  Se a fonte cair, a importação continua: você confirma os dados do
  arquivo na mão.
- **“Metadados só no Wi-Fi”**: quando o navegador informa que a conexão é
  de celular (`navigator.connection.type`), a busca espera. Limite
  honesto: muitos navegadores não informam o tipo de conexão (a
  velocidade estimada não distingue Wi-Fi de celular); nesses casos a
  busca pode acontecer, e o ajuste declara isso na tela.
- **Voz**: por padrão, só voz **local** do aparelho
  (`voice.localService`) — o texto narrado não sai daqui. Voz **online**
  pode enviar o texto ao fornecedor da voz e só é usada se você ligar
  “Permitir voz online” em Vozes/Ajustes (desligado de fábrica); cada voz
  é rotulada Local/Online na lista, inclusive a entrada “padrão”, pelo
  tipo da voz que seria realmente escolhida (sem voz utilizável, ela
  aparece como indisponível, nunca como Local). Sem voz pt-BR local e sem essa
  permissão, o site avisa e orienta instalar uma voz do aparelho.
  As vozes Piper e Kokoro rodam no aparelho (download sob demanda,
  texto não sai daqui); expressivas ainda não narram na hora — a
  tela diz isso sem botão falso.
  Clonagem da própria voz continua futura, só
  com consentimento explícito.
- **Serviços de terceiros** (veem IP e navegador de quem acessa, como em
  qualquer site): fontes e ícones do Google Fonts (Roboto Flex, Fraunces
  e Material Symbols Rounded), login em `accounts.google.com`, leitor de
  PDF (PDF.js oficial da Mozilla, versão pinada) via CDN jsDelivr
  (`cdn.jsdelivr.net` — só o código da biblioteca; o PDF é lido
  localmente) e as bases de metadados/capas acima. A CSP do
  `netlify.toml` libera só esses hosts, sem `https:` genérico.
- EPUB com DRM (encryption.xml com algoritmo de proteção, `rights.xml`
  ou licença LCP) não abre, com mensagem específica; `encryption.xml`
  ilegível é tratado como protegido, nunca passa em silêncio.

## Rodar local

```bash
npx serve .        # ou qualquer servidor estático
```

Abrir o `index.html` direto do disco (`file://`) limita IndexedDB e o login
Google — prefira um servidor local.


## Processamento rápido online (30/12/2026)

Pesquisa: Google Cloud TTS (4M WaveNet/1M Neural2 grátis/mês) e Azure
(500 mil neural/mês) exigem conta de faturamento e chave — risco de
gasto e passo manual; Cloudflare Workers AI não tem voz pt-BR
(Aura en/es, MeloTTS descontinuado); Hugging Face não dá crédito
grátis confiável. Rota sem gasto nem chave: vozes neurais pt-BR do
serviço de leitura do Microsoft Edge, via função própria
(`netlify/functions/tts-rapido.mjs`, Francisca/Antônio), **opt-in
desligado de fábrica** — o texto só sai do aparelho com o ajuste
ligado e voz online escolhida. Áudio entra no cache de capítulo do
aparelho (pré-geração em paralelo, 4 por vez) e a falha cai para a
voz local baixada. Serviço não oficial, sem SLA: se mudar, o
fallback local segura a leitura.

## Narração expressiva no Colab (opcional, mantida)

Além do processamento rápido online e das vozes locais, o fluxo Colab
continua: no detalhe do livro, exportar capítulo/livro gera o JSON de
tarefas (frases normalizadas); o caderno
`~/workspace/audiolivros-colab/audiolivros-livro-colab.ipynb` gera MP3
por frase e por capítulo com a voz expressiva original (Marina/Rafael,
VoxCPM2 Apache-2.0, sem clonar ninguém), retomável pelo zip parcial;
importar o pacote grava cada frase no cache de áudio e a voz expressiva
toca offline sem síntese. Grátis, na conta Google do próprio Samuel;
texto do livro fica na conta dele durante a geração.

## Correções de áudio e confiabilidade (2027-01-01, não publicado)

- Dora Clara (padrão) e Marina Expressiva não são trocadas de forma
  permanente em aparelho fraco: Piper só toca enquanto o Kokoro
  aquece e a próxima tentativa volta à voz escolhida. A tela mostra
  a voz que está tocando quando ela difere da escolhida.
- Cache de áudio v2 com receita/hash da voz, teto de 384 MB/1.500
  itens e poda; pré-geração só conta o que realmente guardou.
  Poda e espaço leem índice de metadados de tamanho (cache
  próprio + header por trecho), sem materializar todos os blobs;
  legado sem índice reconcilia uma vez e entra no índice.
- Pacote do Colab (exportado a 1×) toca em qualquer velocidade sem
  ressintetizar; velocidade combina síntese (0,5–2×) e playbackRate.
- Pause/skip retomam no ponto exato, inclusive seek/skip feito
  pausado (ponto pendente consumido no play, neural e navegador);
  Media Session com play/pause/seek e posição; watchdog em voz
  do navegador e online. Fallback temporário enquanto o Kokoro
  aquece tem prazo lido de verdade: aqueceu volta à escolhida,
  estourou declara e só tenta de novo no próximo play.
- Motor (wasm/ONNX) entra no cache após o primeiro download: voz
  baixada funciona offline. Amostras de voz (novas e Piper) fora
  do precache e da abertura: sob demanda versionadas, cache
  runtime do service worker depois da primeira ouvida.
- Timer de sono não vem mais ligado de fábrica (padrão desligado).
- Voz online Francisca/Antônio segue opcional e desligada de
  fábrica, com fila, limites e timeout. Risco declarado: o
  processamento rápido depende de serviço de leitura de terceiros
  sem contrato oficial; pode parar ou mudar sem aviso, e o texto
  narrado sai do aparelho só com o consentimento ligado.
- Pendente: teste no aparelho (POCO) de Kokoro/Piper reais,
  offline, autoplay, Media Session e download/apagar vozes.


## Voz do navegador e metadados (01/01/2027)

Decisão de Samuel: esquece outras vozes na web. A lista de Vozes mostra só
`speechSynthesis` em português; a padrão é a melhor pt-BR do aparelho
(Google/Microsoft natural quando existe, com permissão de voz online do
navegador ligada/desligável em Vozes). Ritmo/tom padrão naturais (1,00),
frases curtas com pausa por pontuação, acompanhar leitura mantido.
Scripts neurais antigos não carregam, não estão no precache e respondem
404 no Netlify; a função `tts-rapido` responde 410. Escolha neural salva
migra para a padrão do navegador sem erro.

Metadados: título nunca é nome técnico (`scan-…`, `import-…`, hash/uuid).
Embutido primeiro (OPF do EPUB, metadados do PDF, capa/autor do arquivo);
nome do arquivo limpo é o fallback (inclusive "Autor - Título"); online
só aparece como candidato forte (ISBN igual ou título quase igual com
autor compatível). Não há varredura/importação em lote na web.
