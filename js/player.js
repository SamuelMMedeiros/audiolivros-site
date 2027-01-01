/*
 * Audiolivros (site) — voz e player.
 *
 * ESCOLHA DE VOZ DO MVP (declarada, igual à decisão do app Android):
 * o motor é a Web Speech API do navegador (speechSynthesis, voz pt-BR
 * do sistema). Por quê não Kokoro/ONNX no navegador agora:
 *   - exigiria baixar um modelo de dezenas a centenas de MB antes da
 *     primeira frase (o app Android fez a mesma conta e adiou);
 *   - a qualidade pt-BR desses modelos leves ainda é incerta, e uma voz
 *     ruim em português cansa mais que a voz do sistema;
 *   - a voz do navegador começa na hora, offline depois de carregada a
 *     página, e não custa nada.
 * ATUALIZAÇÃO 30/12/2026: Kokoro pt-BR no aparelho (Dora Clara é a
 * voz padrão; Alex, Contador Grave e misturas no mesmo download),
 * motor direto ONNX + fonemização pt-BR. Piper segue como opção.
 * ATUALIZAÇÃO 22/12/2026: vozes neurais Piper pt-BR (Cadu/Faber)
 * entraram como opção baixável (js/tts-piper.js + worker): rodam no
 * aparelho, texto não sai daqui. A voz do navegador continua padrão
 * e é o fallback automático se a neural falhar.
 * A arquitetura é trocável: Voices.list() já expõe "voz criada" e
 * "minha voz" como futuras/indisponíveis (VoiceStudio quando houver
 * computador; clonagem só com consentimento), e o Player fala com o
 * motor por uma camada fina (speakSentence) que um motor futuro
 * (Kokoro WASM, áudio gerado etc.) substitui sem mexer no resto.
 *
 * DIFERENÇA HONESTA vs app: "geração por demanda" no site é preparar
 * (normalizar) as frases do capítulo atual e dos seguintes — não existe
 * arquivo de áudio gerado; a voz sintetiza na hora, frase a frase.
 * Por isso state.gerando é sempre false e não há cache de áudio.
 *
 * PRIVACIDADE DA VOZ: por padrão só voz LOCAL (voice.localService),
 * o texto narrado não sai do aparelho. Voz online (localService=false)
 * pode enviar o texto ao fornecedor da voz e só é usada com o ajuste
 * "Permitir voz online" ligado por você (desligado de fábrica).
 *
 * Limites da Web Speech assumidos aqui:
 *   - pause() do navegador é instável entre navegadores: pausar cancela
 *     a frase e retomar relê a frase atual do começo;
 *   - o volume de uma frase já falando não muda: o fade do timer de
 *     sono vale a partir da próxima frase (frases são curtas);
 *   - sem destaque palavra a palavra confiável: o destaque é da frase.
 *
 * Define window.Audiolivros.Player e .Voices. Depende de data.js e
 * importer.js (Text.normalizeForSpeech) carregados antes.
 */
(function () {
  'use strict';

  var A = (window.Audiolivros = window.Audiolivros || {});
  var synth = typeof window !== 'undefined' && 'speechSynthesis' in window
    ? window.speechSynthesis : null;

  var VOICE_DEFAULT_ID = 'navegador-padrao';
  var VOICE_CREATED_ID = 'voicestudio-criada';   // mesmo id do app Android
  var VOICE_CLONED_ID = 'voicestudio-clonada';   // mesmo id do app Android
  var SAMPLE_TEXT = 'Olá. Esta é a voz que vai ler os seus livros.';
  /* Processamento rápido online (opt-in, desligado de fábrica):
     vozes neurais pt-BR processadas no servidor (função própria no
     Netlify), áudio volta em MP3 e entra no mesmo cache de capítulo
     das vozes locais. Sem consentimento, nada sai do aparelho; se o
     servidor falhar, a narração cai para a voz local baixada. */
  var VOZES_ONLINE_RAPIDAS = [
    { id: 'online:francisca', nome: 'Francisca Rápida', genero: 'Feminina' },
    { id: 'online:antonio', nome: 'Antônio Rápido', genero: 'Masculina' }
  ];
  function isOnlineRapida(id) { return /^online:/.test(String(id || '')); }
  function onlineRapidoPermitido() { return !!settings().processamentoRapidoOnline; }
  var previewId = null; // voz cuja amostra está tocando (toque de novo para parar)
  // Estimativa de leitura pt-BR a 1x, para skip por segundos e duração.
  var CHARS_PER_SECOND = 14;

  function settings() {
    return A.Settings ? A.Settings.load() : (A.DEFAULT_SETTINGS || {});
  }

  /* ================================================================== *
   * Voices
   * ================================================================== */
  function browserVoices() {
    if (!synth) return [];
    try { return synth.getVoices() || []; } catch (e) { return []; }
  }

  function isPortuguese(voice) {
    return /^pt([-_]|$)/i.test(voice.lang || '');
  }
  function isBrazilian(voice) {
    return /^pt[-_]BR$/i.test(String(voice.lang || '').trim());
  }
  function normalizedLang(voice) {
    var lang = String(voice.lang || '').replace('_', '-');
    return lang ? lang.replace(/-([a-z]{2})$/i, function (_, r) {
      return '-' + r.toUpperCase();
    }) : 'pt-BR';
  }
  // Nome claro para testar: "Microsoft Maria - Portuguese (Brazil)"
  // vira "Maria (Microsoft)"; "Google português do Brasil" vira
  // "Português do Brasil (Google)". O nome original fica em
  // nomeOriginal, para conferência.
  function friendlyVoiceName(voice) {
    var raw = String(voice.name || '').trim();
    if (!raw) return 'Voz do navegador';
    var provider = '';
    var name = raw
      .replace(/\s*[-–]\s*(Portuguese|Português|Portugues)\b.*$/i, '')
      .replace(/\s*\((Brazil|Brasil|Portugal)\)\s*$/i, '')
      .trim();
    var m = name.match(/^(Microsoft|Google|Apple|Amazon|Samsung)\s+(.+)$/i);
    if (m) {
      provider = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
      name = m[2].trim();
    }
    name = name.replace(/\s+Online\s*\(Natural\)$/i, ' Natural')
      .replace(/\s*\(Natural\)$/i, ' Natural').trim();
    if (/^portugu[eê]s do brasil$/i.test(name)) name = 'Português do Brasil';
    if (!name) name = raw;
    return provider ? name + ' (' + provider + ')' : name;
  }
  // pt-BR primeiro, local antes de online, padrão do sistema na
  // frente e nome em ordem alfabética; sem duplicar a mesma voz.
  function portugueseVoices() {
    var seen = {};
    return browserVoices().filter(isPortuguese).filter(function (v) {
      var key = (v.voiceURI || v.name || '') + '|' + normalizedLang(v);
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    }).sort(function (a, b) {
      return (isBrazilian(b) - isBrazilian(a)) ||
        ((b.localService === true) - (a.localService === true)) ||
        (!!b.default - !!a.default) ||
        friendlyVoiceName(a).localeCompare(friendlyVoiceName(b), 'pt-BR');
    });
  }

  function onlineAllowed() {
    return !!settings().vozOnlinePermitida;
  }
  // Voz utilizável: em português e (local OU online com consentimento).
  function voiceUsable(voice) {
    return !!voice && isPortuguese(voice) &&
      (voice.localService === true || onlineAllowed());
  }
  function noVoiceMessage() {
    var pt = browserVoices().filter(isPortuguese);
    if (!synth) return 'Este navegador não tem voz (Web Speech). Tente no Chrome/Edge atualizados.';
    if (!pt.length) {
      return 'Nenhuma voz em português neste aparelho. Instale uma voz pt-BR ' +
        'do aparelho/navegador para ouvir.';
    }
    if (!onlineAllowed() && !pt.some(function (v) { return v.localService === true; })) {
      return 'Só há voz online em português aqui, e ela pode enviar o texto ' +
        'narrado ao fornecedor da voz. Instale uma voz pt-BR local do aparelho ' +
        'ou ative conscientemente "Permitir voz online" em Vozes/Ajustes.';
    }
    return 'Nenhuma voz em português utilizável neste aparelho.';
  }

  function findVoice(id) {
    var voices = browserVoices();
    var pt = voices.filter(voiceUsable);
    if (id && id !== VOICE_DEFAULT_ID) {
      var exact = voices.filter(function (v) {
        return v.voiceURI === id || v.name === id;
      })[0];
      if (exact && voiceUsable(exact)) return exact;
      // Voz escolhida é online sem consentimento (ou sumiu): cai para a
      // local em português, nunca usa a remota em silêncio.
    }
    // Padrão: pt-BR local marcada como default, senão primeira pt-BR
    // utilizável, senão pt utilizável. Sem cair para outra língua mudo.
    return pt.filter(function (v) { return v.default && /pt[-_]BR/i.test(v.lang); })[0] ||
      pt.filter(function (v) { return v.localService && /pt[-_]BR/i.test(v.lang); })[0] ||
      pt.filter(function (v) { return /pt[-_]BR/i.test(v.lang); })[0] ||
      pt[0] || null;
  }

  var Voices = {
    // Vozes pt do navegador e neurais do aparelho.
    list: function () {
      var pt = portugueseVoices();
      // A entrada "padrão" é rotulada pela voz que findVoice realmente
      // escolheria para ela (mesma regra do play/prévia) — nunca um
      // selo Local para uma voz online, nem Local sem voz utilizável.
      var escolhida = findVoice(VOICE_DEFAULT_ID);
      var escolhidaLocal = escolhida ? escolhida.localService === true : null;
      var list = [{
        id: VOICE_DEFAULT_ID,
        nome: 'Voz padrão do navegador (pt-BR)',
        idioma: 'pt-BR',
        padrao: true,
        local: escolhidaLocal === true,
        online: escolhidaLocal === false,
        disponivel: !!synth && !!escolhida,
        tipo: 'navegador',
        motivo: escolhida
          ? (escolhidaLocal
              ? 'Local — usa "' + friendlyVoiceName(escolhida) + '"; o texto não sai do aparelho.'
              : 'Online — usa "' + friendlyVoiceName(escolhida) + '"; o texto narrado pode ir ' +
                'ao fornecedor da voz (permitido por você).')
          : noVoiceMessage()
      }];
      VOZES_ONLINE_RAPIDAS.forEach(function (v) {
        list.push({
          id: v.id, nome: v.nome, idioma: 'pt-BR', genero: v.genero,
          padrao: false, local: false, online: true,
          disponivel: onlineRapidoPermitido(), tipo: 'online-rapida',
          baixada: onlineRapidoPermitido(),
          motivo: onlineRapidoPermitido()
            ? 'Online rápida — o texto da frase é processado no servidor e o áudio fica em cache neste aparelho.'
            : 'Online rápida desligada: ligue “Processamento rápido online” só se concordar em enviar o texto narrado ao servidor.'
        });
      });
      pt.forEach(function (v) {
        var local = v.localService === true;
        list.push({
          id: v.voiceURI || v.name,
          nome: friendlyVoiceName(v),
          nomeOriginal: v.name,
          idioma: normalizedLang(v),
          padrao: !!v.default,
          local: local,
          online: !local,
          disponivel: voiceUsable(v),
          tipo: 'navegador',
          motivo: local ? 'Local — o texto não sai do aparelho.'
            : onlineAllowed()
              ? 'Online — o texto narrado pode ir ao fornecedor da voz (permitido por você).'
              : 'Online — desligada: pode enviar o texto narrado ao fornecedor da voz. ' +
                'Ative "Permitir voz online" só se concordar.'
        });
      });
      if (A.PiperVoices) {
        A.PiperVoices.list().forEach(function (v) {
          list.push({
            id: v.id, nome: v.nome, idioma: 'pt-BR', padrao: false,
            local: true, online: false, disponivel: true, tipo: 'neural',
            baixada: v.baixada, tamanhoMB: v.tamanhoMB,
            primeiraVezMB: v.primeiraVezMB, licenca: v.licenca,
            motivo: v.baixada
              ? 'Neural, no aparelho — o texto não sai daqui.'
              : 'Neural, no aparelho — baixar ' + v.primeiraVezMB +
                ' MB uma vez (Wi-Fi recomendado) para usar.'
          });
        });
      }
      if (A.KokoroVoices) {
        A.KokoroVoices.list().forEach(function (v) {
          list.push({
            id: v.id, nome: v.nome, idioma: 'pt-BR', padrao: v.id === 'kokoro:dora',
            local: true, online: false, disponivel: v.disponivel, tipo: 'neural',
            motor: 'kokoro', baixada: v.baixada, tamanhoMB: v.tamanhoMB,
            primeiraVezMB: v.primeiraVezMB, licenca: v.licenca,
            motivo: v.baixada
              ? 'No aparelho — o texto não sai daqui.'
              : 'Baixe uma vez (' + v.primeiraVezMB +
                ' MB, Wi-Fi recomendado) para ela narrar neste aparelho.'
          });
        });
      }
      list.push({
        id: VOICE_CREATED_ID, nome: 'Voz criada', idioma: 'pt-BR',
        padrao: false, disponivel: false, tipo: 'futura',
        motivo: 'Recurso futuro: uma voz personalizada para narrar seus livros.'
      });
      list.push({
        id: VOICE_CLONED_ID, nome: 'Minha voz', idioma: 'pt-BR',
        padrao: false, disponivel: false, tipo: 'futura',
        motivo: 'Recurso futuro: narrar com a sua própria voz, gravada e autorizada por você.'
      });
      return list;
    },

    // As vozes do navegador carregam de forma assíncrona; ready()
    // espera até aparecer uma voz em português (a lista inicial pode
    // vir vazia ou só com outras línguas), com teto de 2s para não
    // travar o play num aparelho sem voz pt.
    ready: function () {
      if (!synth) return Promise.resolve(Voices.list());
      if (portugueseVoices().length) return Promise.resolve(Voices.list());
      return new Promise(function (resolve) {
        var done = false;
        var finish = function () {
          if (done) return;
          done = true;
          if (synth.removeEventListener) {
            synth.removeEventListener('voiceschanged', check);
          }
          resolve(Voices.list());
        };
        var check = function () {
          if (portugueseVoices().length) finish();
        };
        if (synth.addEventListener) synth.addEventListener('voiceschanged', check);
        setTimeout(finish, 2000);
      });
    },

    // Avisa quando o navegador entrega vozes novas/tardias
    // (voiceschanged), para a tela de Vozes se atualizar sozinha.
    // Devolve a função para cancelar a inscrição.
    onChange: function (callback) {
      if (!synth || !synth.addEventListener || typeof callback !== 'function') {
        return function () {};
      }
      var handler = function () { callback(Voices.list()); };
      synth.addEventListener('voiceschanged', handler);
      return function () {
        if (synth.removeEventListener) {
          synth.removeEventListener('voiceschanged', handler);
        }
      };
    },

    // Amostra ("Ouvir amostra") nunca mata a narração em silêncio:
    // se um livro está tocando, ele pausa de verdade (estado
    // refletido na interface). Tocar de novo na mesma voz para a
    // amostra (retorna 'parada'). Voz específica que sumiu ou é
    // online sem consentimento retorna false — nunca toca outra
    // voz fingindo ser a escolhida. Erro assíncrono da fala vai
    // para onError, se informado.
    preview: function (id, onError) {
      if (!synth) return false;
      if (id === VOICE_CREATED_ID || id === VOICE_CLONED_ID) return false;
      if (A.PiperVoices && A.PiperVoices.isNeural(id)) return false;
      if (A.KokoroVoices && A.KokoroVoices.isKokoro(id)) return false;
      if (isOnlineRapida(id)) return false;
      var s = settings();
      var wanted = id || s.vozPadrao;
      if (previewId === wanted && (synth.speaking || synth.pending)) {
        previewId = null;
        synth.cancel();
        return 'parada';
      }
      var voice;
      // Estrito só quando a voz foi pedida pelo id (botão da lista);
      // sem id, vale a voz salva com o fallback da narração.
      if (id && wanted !== VOICE_DEFAULT_ID) {
        voice = browserVoices().filter(function (v) {
          return v.voiceURI === wanted || v.name === wanted;
        })[0];
        if (!voice || !voiceUsable(voice)) return false;
      } else {
        voice = findVoice(wanted);
        if (!voice) return false;
      }
      if (state.tocando) pauseInternal(), saveProgress(), emit();
      var utterance = new SpeechSynthesisUtterance(SAMPLE_TEXT);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = clamp(Number(s.ritmoVoz) || 1, 0.5, 2); // amostra: mesma faixa assada dos motores
      utterance.pitch = clamp(Number(s.tomVoz) || 1, 0, 2);
      var previewWatchdog = setTimeout(function () {
        if (previewId !== wanted) return;
        previewId = null;
        try { synth.cancel(); } catch (e) {}
        if (typeof onError === 'function') {
          onError('A amostra não tocou. Confira o volume e tente de novo.');
        }
      }, 15000);
      utterance.onend = function () {
        clearTimeout(previewWatchdog);
        if (previewId === wanted) previewId = null;
      };
      utterance.onerror = function (event) {
        clearTimeout(previewWatchdog);
        if (previewId === wanted) previewId = null;
        if (event && (event.error === 'interrupted' || event.error === 'canceled')) return;
        if (typeof onError === 'function') {
          onError('A amostra não tocou. Confira o volume e tente de novo.');
        }
      };
      previewId = wanted;
      synth.cancel();
      synth.speak(utterance);
      return true;
    },
    noVoiceMessage: noVoiceMessage,
    isOnlineRapida: isOnlineRapida,
    onlineRapidoPermitido: onlineRapidoPermitido,
    amostraOnline: function (id) {
      return sintetizarOnlineRapida(id, SAMPLE_TEXT, 1, { prioridade: 2, origem: 'amostra' });
    },
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /* ================================================================== *
   * Player
   * ================================================================== */
  var state = {
    bookId: null,
    titulo: '',
    autor: '',
    capaUrl: '',
    capitulo: 0,
    capituloTitulo: '',
    frase: 0,
    totalFrases: 0,          // frases do capítulo atual
    tocando: false,
    velocidade: 1,
    sonoRestanteMs: null,    // null = sem timer
    sonoFimCapitulo: false,
    erro: '',                // último erro de voz (mostrado na interface)
    gerando: false,          // sintetizando a frase atual
    gerandoDesde: 0,         // início da espera (contador na tela)
    vozEscolhidaId: '',      // voz salva/escolhida pela pessoa
    vozEfetivaId: '',        // voz que está narrando de fato agora
    vozEfetivaNome: '',
    vozFallbackMotivo: '',   // por que a efetiva difere da escolhida
    posicaoSegundos: 0,      // posição estimada no capítulo
    duracaoCapituloSegundos: 0,
    // Seção fora da história pulada por último (nunca em silêncio:
    // a interface mostra categoria/confiança e "ouvir mesmo assim").
    secaoPulada: null,       // {indice,titulo,rotulo,confianca,em}
    secaoAguardando: null,   // {indice,titulo,rotulo,confianca} perguntando
    preGeracao: null         // snapshot da preparação visível (ver abaixo)
  };

  var onState = null;
  var onError = null;
  var onPerguntarSecao = null; // (info) -> Promise<'pular'|'ouvir'|...>
  var onSecaoPulada = null;    // (info) -> aviso na interface
  var pendenteDecisaoSecao = -1; // capítulo aguardando decisão ao dar play
  var resolvendoSecao = false;   // evita avanço duplo durante a pergunta
  var consecutiveErrors = 0; // freio: 3 erros seguidos param a narração
  var playToken = 0;         // guarda de geração do play() assíncrono
  var book = null;           // livro atual (objeto completo, com capaBlob)
  var chapters = [];         // capítulos do livro atual
  var prepared = new Map();  // "cap:frase" -> texto normalizado p/ voz
  var generation = 0;        // invalida callbacks de frases canceladas
  var sleepDeadline = null;  // timestamp do fim do timer de sono
  var sleepInterval = null;
  var keepAliveInterval = null;
  var speakingSince = null;  // início do trecho tocando (estatísticas)
  var neuralAudio = null;    // <audio> reutilizável (desbloqueado no toque)
  var neuralUrl = '';
  var neuralCache = new Map(); // voz:livro:cap:frase:pedaço:vel -> Promise<Blob>
  var neuralProntos = new Set(); // chaves já resolvidas (gapless sem piscar)
  var failedNeuralVoices = {}; // vozes que falharam/demoraram nesta sessão
  var failedNeuralMotors = {};
  var warmNeuralMotors = {};
  var autoplayBlocked = false;
  var audioUnlocked = false;
  var fallbackVoiceId = '';    // voz baixada assumindo quando a escolhida falha
  var fallbackTemporario = false; // Piper imediata enquanto o Kokoro aquece
  var fallbackMotivo = '';
  var fallbackAte = 0;         // prazo do fallback temporário (aquecimento)
  var fallbackExpiradoPara = ''; // escolhida que já estourou o prazo: sem rearmar
  var failedAte = {};          // voz/motor falho expira: não aposenta na sessão
  var neuralAtual = null;      // pedaço em reprodução (offset p/ pause/skip)
  var pausaRetomavel = null;   // áudio pausado com offset, pronto p/ retomar
  var inicioPendente = null;   // {cap, fra, chars} seek/skip feito pausado
  var webspeechAtual = null;   // {inicio, texto, rate} p/ offset/watchdog
  var webspeechWatchdog = null;
  var aquecimentoAtual = null; // {chave, promise, em} dedupe do aquecer()
  var onlineFila = [];         // fila com prioridade do processamento online
  var onlineAtivas = 0;
  var onlineAbortos = {};      // origem -> Set de AbortController
  var onlineEmVoo = {};        // origem -> Set de itens (cancelar marca o item)
  var onlineBloqueadoAte = 0;  // 429 do servidor: respeita e cai p/ local
  var neuralWatchdog = null;   // destrava síntese que nunca vira som
  var watchdogReinicios = 0;   // resets de motor seguidos sem som (teto 1)
  var gerandoTicker = null;    // contador "Preparando a voz… Ns"
  function startGerandoTicker() {
    if (gerandoTicker) return;
    gerandoTicker = setInterval(function () {
      if (state.gerando) emit();
      else { clearInterval(gerandoTicker); gerandoTicker = null; }
    }, 1000);
  }
  var unsavedSeconds = 0;
  var preGeracaoCancelada = false; // compat: espelha o job atual
  var preJob = null;               // preparação visível em andamento/pausada
  var prePersistida = null;        // último estado salvo (reload)
  var preTicker = null;            // 1s: ETA/tempo decorrido na tela
  var preEstimativaCache = null;   // {chave, em, valor} estimarPreGeracao
  var aquecimentoSeq = 0; // só o aquecimento mais novo pré-gera
  /* ---- Tiers por capacidade do aparelho ----
     Nenhum aparelho fica de fora: fraco narra com a voz leve
     (Piper) e pedaços maiores/pré-geração funda; forte usa
     Kokoro com pedaço menor e resposta rápida. A medida real
     de síntese (ms por caractere, guardada) rebaixa o tier se
     o papel prometer mais que o aparelho entrega. */
  var tierCache = null;
  /* RTF guardado só vale com data e amostras de motor QUENTE:
     medida antiga (que incluía fila + cold start de 92 MB) inflava
     o número e rebaixava o aparelho para sempre. Registro legado
     sem data é ignorado. O tier ajusta pedaço/pré-busca, NUNCA
     troca a voz escolhida (Dora/Marina não viram Piper permanente
     em aparelho fraco; no máximo Piper temporária aquecendo). */
  function rtfGuardado(motor) {
    try {
      var bruto = localStorage.getItem('audiolivros_rtf_' + motor);
      if (!bruto) return 0;
      var reg = JSON.parse(bruto);
      if (!reg || typeof reg !== 'object' || !reg.em) return 0;
      if (Date.now() - reg.em > 7 * 24 * 3600 * 1000) return 0;
      var ms = Number(reg.ms) || 0;
      return ms >= 1 && ms <= 200 ? ms : 0;
    } catch (e) { return 0; }
  }
  function registrarRtf(motor, msTotal, chars, motorQuente) {
    if (!motorQuente || chars < 80) return; // cold start/fila não é RTF
    var msPorChar = msTotal / chars;
    if (!(msPorChar >= 1 && msPorChar <= 200)) return;
    var anterior = rtfGuardado(motor);
    var novo = anterior ? anterior * 0.75 + msPorChar * 0.25 : msPorChar;
    try {
      localStorage.setItem('audiolivros_rtf_' + motor, JSON.stringify({
        ms: Math.round(novo * 10) / 10, em: Date.now()
      }));
    } catch (e) {}
    /* Tier congelado na sessão: mudar split no meio invalida
       prefetch/aquecimento já gerados (chave é o texto do pedaço).
       Medida nova vale na próxima abertura. */
  }
  function tierAparelho() {
    if (tierCache) return tierCache;
    var cores = navigator.hardwareConcurrency || 2;
    var mem = navigator.deviceMemory || 0; // 0 = navegador não conta
    var nivel = 'medio';
    if (cores >= 8 && (mem === 0 || mem >= 4) && self.crossOriginIsolated) nivel = 'forte';
    else if (cores <= 4 || (mem && mem <= 2)) nivel = 'fraco';
    var rtf = rtfGuardado('kokoro');
    var params = {
      forte: { primeiro: 64, resto: 180, prefetch: 3 },
      medio: { primeiro: 56, resto: 160, prefetch: 4 },
      fraco: { primeiro: 48, resto: 140, prefetch: 5 }
    }[nivel];
    /* Motor medido lento: pedaço MENOR (120-140) corta a espera
       quando o cache fura (conselho 01/01: chunk 120-160) e a
       pré-busca mais funda absorve a variação, sem trocar a voz. */
    if (rtf > 45) { params.resto = Math.min(params.resto, 130); params.prefetch += 2; }
    tierCache = { nivel: nivel, cores: cores, memoriaGB: mem, rtfKokoro: rtf,
      primeiro: params.primeiro, resto: params.resto, prefetch: params.prefetch };
    return tierCache;
  }
  /* Cache de áudio gerado (Cache Storage v2): a chave leva versão
     da receita da voz + velocidade assada + SHA-256 do texto —
     trocar a mistura da Marina ou o normalizador não serve áudio
     velho, e colisão de hash curto não troca a frase. Pacote do
     Colab tem chave própria SEM velocidade: toca em qualquer
     velocidade via playbackRate. Teto em bytes/itens com poda dos
     mais antigos; gravar é aguardado (pré-gerar não finge sucesso).
     O cache v1 é lido como legado (mesma voz/texto) e migrado. */
  var RECEITA_VERSAO = 'r2';
  var AUDIO_CACHE = 'audiolivros-audio-v2';
  var AUDIO_CACHE_LEGADO = 'audiolivros-audio-v1';
  var CACHE_MAX_BYTES = 384 * 1024 * 1024; // piso; sobe pela quota real
  var CACHE_MAX_ITENS = 60000; // livro inteiro são dezenas de milhares
  var tetoCacheAtualizadoEm = 0;
  var quotaCacheInfo = { quotaBytes: 0, usoBytes: 0, persistente: false };
  /* Teto pela quota REAL do aparelho (storage.estimate + persist),
     não um número fixo: no POCO o teto artificial de 384MB
     desabilitava preparar o livro. Reserva espaço p/ o resto do
     app/modelos; sem estimate, fica o piso. */
  function atualizarTetoCache(audioBytes) {
    var agora = Date.now();
    if (agora - tetoCacheAtualizadoEm < 60000 && quotaCacheInfo.quotaBytes) {
      return Promise.resolve(CACHE_MAX_BYTES);
    }
    tetoCacheAtualizadoEm = agora;
    if (!navigator.storage || !navigator.storage.estimate) {
      return Promise.resolve(CACHE_MAX_BYTES);
    }
    var pedirPersist = navigator.storage.persist
      ? navigator.storage.persist().catch(function () { return false; })
      : Promise.resolve(false);
    return pedirPersist.then(function (persistente) {
      return navigator.storage.estimate().then(function (est) {
        var quota = Number(est && est.quota) || 0;
        var uso = Number(est && est.usage) || 0;
        quotaCacheInfo = { quotaBytes: quota, usoBytes: uso,
          persistente: !!persistente };
        if (quota > 0) {
          var foraDoAudio = Math.max(0, uso - (audioBytes || 0));
          var disponivel = quota - foraDoAudio - 256 * 1024 * 1024;
          CACHE_MAX_BYTES = Math.max(384 * 1024 * 1024,
            Math.min(4 * 1024 * 1024 * 1024, disponivel));
        }
        return CACHE_MAX_BYTES;
      });
    }).catch(function () { return CACHE_MAX_BYTES; });
  }
  var ultimaPodaCache = 0;
  function hashTexto(s) { // só p/ chave legada v1 e dedupe em memória
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16) + (h1 >>> 0).toString(16);
  }
  function hashForte(texto) {
    if (self.crypto && crypto.subtle && crypto.subtle.digest) {
      return crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto))
        .then(function (buf) {
          return Array.prototype.map.call(new Uint8Array(buf), function (b) {
            return ('0' + b.toString(16)).slice(-2);
          }).join('').slice(0, 40);
        }).catch(function () { return hashTexto(texto) + texto.length; });
    }
    return Promise.resolve(hashTexto(texto) + texto.length);
  }
  function receitaVoz(vozId) {
    var motor = A.KokoroVoices && A.KokoroVoices.isKokoro(vozId)
      ? A.KokoroVoices : A.PiperVoices;
    if (motor && motor.receitaId) {
      try { return motor.receitaId(vozId); } catch (e) {}
    }
    return String(vozId || '');
  }
  function chaveAudio(vozId, velocidadeAssada, texto) {
    return hashForte(texto).then(function (h) {
      return RECEITA_VERSAO + '|' + receitaVoz(vozId) + '|' +
        velocidadeAssada.toFixed(2) + '|' + h;
    });
  }
  function chaveColab(vozId, texto) {
    return hashForte(texto).then(function (h) {
      return RECEITA_VERSAO + '|colab|' + receitaVoz(vozId) + '|' + h;
    });
  }
  function audioCacheLerChave(cacheNome, chave) {
    if (!self.caches) return Promise.resolve(null);
    return caches.open(cacheNome)
      .then(function (c) { return c.match('/__audio/' + encodeURIComponent(chave)); })
      .then(function (r) {
        if (r) tocarIndiceCache(cacheNome, chave);
        return r ? r.blob() : null;
      })
      .catch(function () { return null; });
  }
  /* Índice de metadados de tamanho: poda e espaço leem SÓ o índice
     (cache próprio, JSON url -> bytes), nunca todos os blobs — com
     1.500 trechos, materializar cada áudio só para somar o tamanho
     travava o celular. O tamanho também vai no header da resposta
     guardada, então entrada sem índice (legado v1, índice despejado
     pelo navegador, outra aba) é reconciliada uma única vez pelo
     header e, só sem header, pelo blob; depois entra no índice.
     Persistência com debounce: fechar a página antes dela só faz a
     próxima reconciliação reler o header dos faltantes. */
  var AUDIO_META_CACHE = 'audiolivros-audio-meta-v1';
  var AUDIO_META_URL = '/__audio-meta/indice-tamanhos.json';
  var indiceTamanhos = null;   // Map 'cache|url' -> meta (null: não lido)
  /* Meta v2: {b:bytes, l:livroId, c:capitulo, m:marcado(manter),
     u:ultimoUso}. É o que torna a poda LRU de verdade (uso atualiza
     u, sem regravar o blob) e protege o livro/capítulo atual, o que
     está preparando e o que a pessoa marcou para manter: a poda
     apaga primeiro o resto, do menos usado para o mais usado, e só
     encosta em protegido se não houver outro jeito de caber — o
     capítulo tocando/preparando nunca sai na poda automática. */
  var indiceCarregando = null;
  var indicePersistirTimer = null;
  var indicePersistirFila = Promise.resolve();
  function urlAbsolutaCache(url) {
    try { return new URL(url, self.location.href).href; }
    catch (e) { return String(url); }
  }
  function chaveIndice(cacheNome, url) {
    return cacheNome + '|' + urlAbsolutaCache(url);
  }
  function carregarIndiceTamanhos() {
    if (indiceTamanhos) return Promise.resolve(indiceTamanhos);
    if (indiceCarregando) return indiceCarregando;
    if (!self.caches) {
      indiceTamanhos = new Map();
      return Promise.resolve(indiceTamanhos);
    }
    indiceCarregando = caches.open(AUDIO_META_CACHE)
      .then(function (c) { return c.match(AUDIO_META_URL); })
      .then(function (r) { return r ? r.json() : null; })
      .then(function (dados) {
        indiceTamanhos = new Map();
        var itens = dados && dados.itens;
        if (itens) Object.keys(itens).forEach(function (k) {
          var v = itens[k];
          var meta = (v && typeof v === 'object')
            ? { b: Number(v.b) || 0, l: v.l != null ? v.l : null,
                c: typeof v.c === 'number' ? v.c : null,
                m: !!v.m, u: Number(v.u) || 0 }
            : { b: Number(v) || 0, l: null, c: null, m: false, u: 0 };
          if (meta.b > 0) indiceTamanhos.set(k, meta);
        });
        return indiceTamanhos;
      })
      .catch(function () { indiceTamanhos = new Map(); return indiceTamanhos; })
      .then(function (mapa) { indiceCarregando = null; return mapa; });
    return indiceCarregando;
  }
  function persistirIndiceTamanhos() {
    if (!self.caches || !indiceTamanhos) return Promise.resolve();
    if (indicePersistirTimer) {
      clearTimeout(indicePersistirTimer);
      indicePersistirTimer = null;
    }
    var itens = {};
    indiceTamanhos.forEach(function (meta, k) { itens[k] = meta; });
    var corpo = JSON.stringify({ v: 2, itens: itens });
    indicePersistirFila = indicePersistirFila.then(function () {
      return caches.open(AUDIO_META_CACHE).then(function (c) {
        return c.put(AUDIO_META_URL, new Response(corpo, {
          headers: { 'Content-Type': 'application/json' }
        }));
      });
    }).catch(function () {});
    return indicePersistirFila;
  }
  function agendarPersistirIndice() {
    if (indicePersistirTimer) return;
    indicePersistirTimer = setTimeout(function () {
      indicePersistirTimer = null;
      persistirIndiceTamanhos();
    }, 1500);
  }
  function registrarTamanhoCache(cacheNome, url, bytes, metaExtra) {
    return carregarIndiceTamanhos().then(function (indice) {
      var k = chaveIndice(cacheNome, url);
      var atual = indice.get(k) || { b: 0, l: null, c: null, m: false, u: 0 };
      var novo = { b: bytes,
        l: metaExtra && metaExtra.livroId != null ? metaExtra.livroId : atual.l,
        c: metaExtra && typeof metaExtra.capitulo === 'number'
          ? metaExtra.capitulo : atual.c,
        m: atual.m || !!(metaExtra && metaExtra.marcado),
        u: Date.now() };
      indice.set(k, novo);
      agendarPersistirIndice();
    }).catch(function () {});
  }
  /* Uso real renova o LRU (só o metadado, nunca o blob). */
  function tocarIndiceCache(cacheNome, chave) {
    if (!indiceTamanhos) return;
    var meta = indiceTamanhos.get(
      chaveIndice(cacheNome, '/__audio/' + encodeURIComponent(chave)));
    if (meta && Date.now() - (meta.u || 0) > 60000) {
      meta.u = Date.now();
      agendarPersistirIndice();
    }
  }
  /* Áudio já guardado adotado por um escopo (preparação conferiu
     que existe): sem isto o metadado antigo sem livro/capítulo
     ficava nível 0 e a poda LRU podia apagar, no meio da própria
     preparação, trecho que ela contou como pronto/marcado. */
  function adotarMetaCache(cacheNome, chave, metaExtra) {
    if (!metaExtra) return Promise.resolve();
    return carregarIndiceTamanhos().then(function (indice) {
      var k = chaveIndice(cacheNome,
        '/__audio/' + encodeURIComponent(chave));
      var meta = indice.get(k);
      if (!meta) {
        meta = { b: 0, l: null, c: null, m: false, u: 0 };
        indice.set(k, meta);
      }
      if (metaExtra.livroId != null) meta.l = metaExtra.livroId;
      if (typeof metaExtra.capitulo === 'number') {
        meta.c = metaExtra.capitulo;
      }
      if (metaExtra.marcado) meta.m = true;
      meta.u = Date.now();
      agendarPersistirIndice();
    }).catch(function () {});
  }
  /* Nível de proteção na poda: 0 apaga primeiro; 1 marcado/outro
     livro protegido; 2 livro atual/preparando (outro capítulo);
     3 capítulo tocando ou escopo preparando agora — nunca apaga
     na poda automática (estourar o teto mole é melhor que sumir
     com o áudio que a pessoa está ouvindo/preparando). */
  function nivelProtecaoCache(meta) {
    if (!meta) return 0;
    var livroAtual = state.bookId != null ? state.bookId
      : (book ? book.id : null);
    var preparando = (typeof preJob !== 'undefined' && preJob &&
      (preJob.status === 'gerando' || preJob.status === 'conferindo' ||
       preJob.status === 'pausado' || preJob.status === 'preparando'))
      ? preJob : null;
    if (preparando && meta.l != null &&
        String(meta.l) === String(preparando.livroId) &&
        (preparando.escopo === 'livro' ||
         meta.c === preparando.capitulo)) return 3;
    if (livroAtual != null && meta.l != null &&
        String(meta.l) === String(livroAtual)) {
      return meta.c === state.capitulo ? 3 : 2;
    }
    if (meta.m) return 1;
    return 0;
  }
  /* Chaves + tamanhos de um cache sem ler blob conhecido: o índice
     responde; faltante lê header (ou blob legado) uma vez e entra
     no índice; entrada do índice sem áudio correspondente sai. */
  function reconciliarCacheAudio(cacheNome) {
    return Promise.all([caches.open(cacheNome), carregarIndiceTamanhos()])
      .then(function (par) {
        var c = par[0];
        var indice = par[1];
        return c.keys().then(function (keys) {
          var urls = keys.map(function (k) {
            return typeof k === 'string' ? k : k.url;
          });
          var presentes = new Set(urls.map(function (u) {
            return chaveIndice(cacheNome, u);
          }));
          var mudou = false;
          Array.from(indice.keys()).forEach(function (k) {
            if (k.indexOf(cacheNome + '|') === 0 && !presentes.has(k)) {
              indice.delete(k);
              mudou = true;
            }
          });
          var tamanhos = new Array(urls.length).fill(0);
          var metas = new Array(urls.length).fill(null);
          var faltantes = [];
          urls.forEach(function (u, i) {
            var meta = indice.get(chaveIndice(cacheNome, u));
            if (meta && meta.b > 0) { tamanhos[i] = meta.b; metas[i] = meta; }
            else faltantes.push(i);
          });
          return Promise.all(faltantes.map(function (i) {
            return c.match(keys[i]).then(function (r) {
              if (!r) return 0;
              var cab = r.headers && r.headers.get
                ? Number(r.headers.get('x-audiolivros-bytes')) : 0;
              if (cab > 0) return cab;
              return r.blob().then(function (b) { return b ? b.size : 0; });
            }).catch(function () { return 0; }).then(function (n) {
              tamanhos[i] = n;
              if (n > 0) {
                /* Preserva adoção prévia (livro/capítulo/marcado
                   com b ainda 0): reconciliar não desprotege. */
                var previa = indice.get(chaveIndice(cacheNome, urls[i]));
                metas[i] = { b: n,
                  l: previa ? previa.l : null,
                  c: previa ? previa.c : null,
                  m: previa ? !!previa.m : false,
                  u: previa ? previa.u || 0 : 0 };
                indice.set(chaveIndice(cacheNome, urls[i]), metas[i]);
                mudou = true;
              }
            });
          })).then(function () {
            if (mudou) agendarPersistirIndice();
            return { cache: c, keys: keys, urls: urls, tamanhos: tamanhos,
              metas: metas,
              total: tamanhos.reduce(function (x, n) { return x + n; }, 0) };
          });
        });
      });
  }
  function podarAudioCache(forcar) {
    if (!self.caches) return Promise.resolve();
    var agora = Date.now();
    if (!forcar && agora - ultimaPodaCache < 60000) return Promise.resolve();
    ultimaPodaCache = agora;
    /* Teto é do conjunto v2+legado (é assim que o espaço é
       contado): podar só o v2 deixava o legado estourando o
       teto para sempre e a preparação recusando sem saída. */
    return Promise.all([reconciliarCacheAudio(AUDIO_CACHE),
      reconciliarCacheAudio(AUDIO_CACHE_LEGADO)]).then(function (partes) {
      var entradas = [];
      partes.forEach(function (info, p) {
        var nome = p === 0 ? AUDIO_CACHE : AUDIO_CACHE_LEGADO;
        info.keys.forEach(function (_, i) {
          entradas.push({ info: info, nome: nome, i: i,
            nivel: nivelProtecaoCache(info.metas[i]),
            u: (info.metas[i] && info.metas[i].u) || 0,
            bytes: info.tamanhos[i] || 0 });
        });
      });
      var total = entradas.reduce(function (x, e) {
        return x + e.bytes;
      }, 0);
      /* LRU com proteção: menos usado primeiro, protegido por
         último e o nível 3 (tocando/preparando) nunca. */
      entradas.sort(function (a, b) {
        if (a.nivel !== b.nivel) return a.nivel - b.nivel;
        return a.u - b.u;
      });
      var apagar = [];
      for (var oi = 0; oi < entradas.length &&
          (total > CACHE_MAX_BYTES ||
           entradas.length - apagar.length > CACHE_MAX_ITENS); oi++) {
        var e = entradas[oi];
        if (e.nivel >= 3) continue;
        total -= e.bytes;
        apagar.push(e);
      }
      if (!apagar.length) return null;
      return carregarIndiceTamanhos().then(function (indice) {
        apagar.forEach(function (e) {
          indice.delete(chaveIndice(e.nome, e.info.urls[e.i]));
        });
        agendarPersistirIndice();
        return Promise.all(apagar.map(function (e) {
          return e.info.cache.delete(e.info.keys[e.i]);
        }));
      });
    }).catch(function () {});
  }
  /* Grava e CONFIRMA: resolve true só se o áudio ficou guardado.
     Quota cheia poda e tenta uma vez; falhou, quem chamou sabe. */
  function audioCacheGravar(chave, blob, metaExtra) {
    if (!self.caches || !blob || !blob.size) return Promise.resolve(false);
    var url = '/__audio/' + encodeURIComponent(chave);
    function tentar() {
      return caches.open(AUDIO_CACHE).then(function (c) {
        return c.put(url, new Response(blob, {
          headers: { 'Content-Type': blob.type || 'audio/wav',
            'X-Audiolivros-Bytes': String(blob.size) }
        }));
      }).then(function () {
        // Índice é metadado: falhar nele não desfaz o áudio guardado
        // (a reconciliação relê o header depois).
        return registrarTamanhoCache(AUDIO_CACHE, url, blob.size, metaExtra);
      }).then(function () { return true; });
    }
    return tentar().catch(function () {
      return podarAudioCache(true).then(tentar).catch(function () { return false; });
    }).then(function (ok) {
      if (ok) {
        /* Throttle de 60s não pode deixar geração rápida (online)
           estourar itens/bytes entre podas: índice já diz se
           passou do teto, aí poda na hora. */
        var excesso = false;
        if (indiceTamanhos) {
          if (indiceTamanhos.size > CACHE_MAX_ITENS) excesso = true;
          else {
            var soma = 0;
            indiceTamanhos.forEach(function (m) { soma += m.b || 0; });
            excesso = soma > CACHE_MAX_BYTES;
          }
        }
        podarAudioCache(excesso);
      }
      return ok;
    });
  }
  /* Velocidade em duas camadas, igual para todo motor: assa na
     síntese só 0,5–2× (faixa que Kokoro/Piper/online aceitam) e o
     resto vira playbackRate com pitch preservado. É o que faz o
     pacote do Colab (assado a 1×) tocar em qualquer velocidade e
     a troca de velocidade valer na hora, sem ressintetizar. */
  function velocidadeTotal() {
    return clamp(state.velocidade * (Number(settings().ritmoVoz) || 1), 0.25, 3.75);
  }
  function velocidadeAssada(total) {
    return Math.round(clamp(total == null ? velocidadeTotal() : total, 0.5, 2) * 20) / 20;
  }
  function taxaReproducao(blob) {
    var base = (blob && blob.__rateBase) || velocidadeAssada();
    return clamp(velocidadeTotal() / base, 0.25, 2.5);
  }

  function atualizarVozEstado() {
    state.vozEscolhidaId = book || state.bookId ? vozEscolhidaId() : (settings().vozPadrao || 'kokoro:dora');
    var efetiva = neuralVoiceId();
    if (!efetiva && webspeechAtual) efetiva = webspeechAtual.vozId || '';
    state.vozEfetivaId = efetiva || state.vozEscolhidaId;
    state.vozEfetivaNome = nomeVozCatalogo(state.vozEfetivaId);
    state.vozFallbackMotivo = state.vozEfetivaId !== state.vozEscolhidaId
      ? (fallbackMotivo || 'outra voz baixada assumiu a narração') : '';
    var ch = currentChapter();
    if (ch) {
      var totalChars = ch.frases.reduce(function (x, f) { return x + f.length; }, 0);
      var antes = 0;
      for (var i = 0; i < Math.min(state.frase, ch.frases.length); i++) {
        antes += ch.frases[i].length;
      }
      var cps = CHARS_PER_SECOND * velocidadeTotal();
      state.duracaoCapituloSegundos = totalChars / cps;
      state.posicaoSegundos = Math.min(state.duracaoCapituloSegundos,
        (antes + offsetAtualChars()) / cps);
    }
  }
  function emit() {
    try { atualizarVozEstado(); } catch (e) {}
    if (onState) {
      try { onState(Object.assign({}, state)); } catch (e) { /* UI não quebra o player */ }
    }
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' +
      String(d.getMonth() + 1).padStart(2, '0') + '-' +
      String(d.getDate()).padStart(2, '0');
  }

  // Tempo ouvido de verdade: o relógio começa quando a fala começa e
  // só fecha ao pausar/parar/terminar — trocar de frase não zera nada.
  function flushListeningSeconds() {
    if (speakingSince) {
      unsavedSeconds += (Date.now() - speakingSince) / 1000;
      speakingSince = state.tocando ? Date.now() : null;
    }
    var whole = Math.floor(unsavedSeconds);
    if (whole > 0 && A.DB) {
      unsavedSeconds -= whole;
      A.DB.addListeningSeconds(todayKey(), whole).catch(function () {});
      if (A.Conta && A.Conta.agendarSync) A.Conta.agendarSync();
    }
  }

  function currentChapter() {
    return chapters[state.capitulo] || null;
  }

  function syncChapterState() {
    var ch = currentChapter();
    state.capituloTitulo = ch ? ch.titulo : '';
    state.totalFrases = ch ? ch.frases.length : 0;
  }

  /* ---------- seções fora da história ----------
     Créditos/sumário/dedicatória/prefácio/notas/apêndice são
     classificados (js/secoes.js) e a leitura decide: ouvir, pular
     COM AVISO ou perguntar. Prólogo/epílogo/desconhecido sempre
     reproduzem; toque explícito na seção sempre ouve. */
  function classificacaoCapitulo(indice) {
    var ch = chapters[indice];
    if (!ch || !A.Secoes) return null;
    if (!ch.secao) {
      // Livro antigo (sem classificação gravada): classifica pelo
      // título/texto/posição e guarda no objeto da sessão.
      ch.secao = A.Secoes.classificarCapitulo({
        titulo: ch.titulo, frases: ch.frases,
        indice: indice, total: chapters.length
      });
    }
    return ch.secao;
  }
  function decisaoCapitulo(indice, explicito) {
    if (!A.Secoes || !book) return 'ouvir';
    var escolhas = book.secoesEscolhas || {};
    return A.Secoes.decidir(classificacaoCapitulo(indice), {
      escolha: escolhas[String(indice)] || null,
      modo: book.modoSecoes || null,
      explicito: !!explicito
    });
  }
  function registrarEscolhaSecao(indice, escolha) {
    if (!book) return;
    if (!book.secoesEscolhas || typeof book.secoesEscolhas !== 'object') {
      book.secoesEscolhas = {};
    }
    book.secoesEscolhas[String(indice)] = escolha;
  }
  function infoSecao(indice) {
    var ch = chapters[indice] || {};
    var secao = classificacaoCapitulo(indice) || {};
    return {
      indice: indice,
      titulo: ch.titulo || ('Capítulo ' + (indice + 1)),
      categoria: secao.categoria || 'desconhecido',
      rotulo: secao.rotulo || 'Seção',
      confianca: secao.confianca || 0,
      motivos: secao.motivos || []
    };
  }
  function avisarSecaoPulada(indice) {
    var info = infoSecao(indice);
    info.em = Date.now();
    state.secaoPulada = info;
    if (onSecaoPulada) {
      try { onSecaoPulada(info); } catch (e) { /* aviso não quebra a leitura */ }
    }
  }
  /*
   * Resolve a partir de `inicio`: pula (avisando) as seções que a
   * regra manda pular e pergunta nas duvidosas, até achar um
   * capítulo para ouvir. Resolve com o índice final, ou -1 se o
   * livro acabou / a pessoa parou no meio da pergunta.
   * opcoes: {explicito, soPular (não pergunta: para no duvidoso e
   * marca pendenteDecisaoSecao), token (playToken da chamada)}
   */
  function resolverSecoes(inicio, opcoes) {
    opcoes = opcoes || {};
    var indice = inicio;
    var visitados = {};
    function passo() {
      while (indice < chapters.length && !visitados[indice]) {
        visitados[indice] = true;
        var decisao = decisaoCapitulo(indice, opcoes.explicito && indice === inicio);
        if (decisao === 'ouvir') return Promise.resolve(indice);
        if (decisao === 'pular') {
          avisarSecaoPulada(indice);
          indice++;
          continue;
        }
        // perguntar
        if (opcoes.soPular || !onPerguntarSecao) {
          if (opcoes.soPular) pendenteDecisaoSecao = indice;
          return Promise.resolve(indice);
        }
        var info = infoSecao(indice);
        state.secaoAguardando = info;
        emit();
        var token = opcoes.token;
        return Promise.resolve()
          .then(function () { return onPerguntarSecao(info); })
          .catch(function () { return 'ouvir'; })
          .then(function (resposta) {
            state.secaoAguardando = null;
            if (token != null && token !== playToken) return -1;
            if (resposta === 'pular') {
              registrarEscolhaSecao(indice, 'pular');
              avisarSecaoPulada(indice);
              indice++;
              return passo();
            }
            // 'ouvir' grava a escolha; cancelar/Esc ouve sem gravar
            // (na dúvida reproduz e pergunta de novo na próxima vez).
            if (resposta === 'ouvir') registrarEscolhaSecao(indice, 'ouvir');
            return indice;
          });
      }
      // Esgotou os capítulos (tudo pulável): devolve o fim, não -1
      // (-1 é só cancelamento durante a pergunta).
      return Promise.resolve(indice);
    }
    return passo();
  }

  // Geração por demanda no site: normaliza as frases do capítulo atual
  // e dos próximos (capitulosFrente) para a voz não esperar nada.
  function prepareAhead() {
    var ahead = Math.max(0, Number(settings().capitulosFrente) || 0);
    var normalize = A.Text ? A.Text.normalizeForSpeech : function (s) { return s; };
    // Janela curta, não capítulos inteiros: normalizar milhares de
    // frases de uma vez bloqueava a tela ao dar play. O resto é
    // normalizado sob demanda em speakCurrent (frase a frase).
    for (var c = state.capitulo; c <= Math.min(chapters.length - 1, state.capitulo + ahead); c++) {
      var ch = chapters[c];
      if (!ch) continue;
      var inicio = c === state.capitulo ? state.frase : 0;
      var fim = Math.min(ch.frases.length, inicio + 40);
      for (var f = inicio; f < fim; f++) {
        var key = c + ':' + f;
        if (!prepared.has(key)) prepared.set(key, normalize(ch.frases[f]));
      }
    }
    // Não guarda o livro inteiro normalizado: só a janela à frente.
    if (prepared.size > 4000) {
      prepared.forEach(function (_, key) {
        var cap = Number(key.split(':')[0]);
        if (cap < state.capitulo) prepared.delete(key);
      });
    }
  }

  function saveProgress(extra) {
    if (!book || !A.DB) return Promise.resolve();
    book.capituloAtual = state.capitulo;
    book.fraseAtual = state.frase;
    // Referência persistente do ponto de leitura (capítulo/frase),
    // mostrada na interface e restaurada ao reabrir o livro.
    book.pontoLeitura = {
      capitulo: state.capitulo, frase: state.frase,
      atualizadoEm: Date.now()
    };
    book.ultimoPlay = Date.now();
    book.velocidade = state.velocidade;
    if (book.status !== 'OUVIDO') book.status = 'OUVINDO';
    if (extra) Object.assign(book, extra);
    return A.DB.putBook(book).catch(function () {});
  }

  function sleepVolume() {
    if (!sleepDeadline || !settings().sonoFade) return 1;
    var remaining = sleepDeadline - Date.now();
    if (remaining >= 30000) return 1;
    return clamp(remaining / 30000, 0, 1);
  }

  function updateMediaSession() {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: state.titulo || 'Audiolivros',
        artist: state.autor || '',
        album: state.capituloTitulo || '',
        artwork: state.capaUrl
          ? [{ src: state.capaUrl, sizes: '512x512', type: 'image/jpeg' }]
          : []
      });
      navigator.mediaSession.playbackState = state.tocando ? 'playing' : 'paused';
      atualizarPosicaoMedia();
    } catch (e) { /* Media Session é bônus, nunca quebra a leitura */ }
  }
  function atualizarPosicaoMedia() {
    if (!('mediaSession' in navigator) ||
        !navigator.mediaSession.setPositionState) return;
    try {
      atualizarVozEstado();
      if (state.duracaoCapituloSegundos > 0) {
        navigator.mediaSession.setPositionState({
          duration: state.duracaoCapituloSegundos,
          position: Math.min(state.posicaoSegundos,
            state.duracaoCapituloSegundos),
          playbackRate: velocidadeTotal()
        });
      }
    } catch (e) {}
  }

  function bindMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    var set = function (action, handler) {
      try { navigator.mediaSession.setActionHandler(action, handler); }
      catch (e) { /* ação não suportada neste navegador */ }
    };
    /* play do sistema NUNCA pausa (antes era toggle: fone pedindo
       play pausava o livro). pause só pausa; seekto vai à posição. */
    set('play', function () { if (!state.tocando) Player.toggle(); });
    set('pause', function () { if (state.tocando) Player.pause(); });
    set('stop', function () { Player.stop(); });
    set('seekbackward', function (details) {
      Player.skip(-(details.seekOffset || settings().passoVoltar || 15));
    });
    set('seekforward', function (details) {
      Player.skip(details.seekOffset || settings().passoAvancar || 15);
    });
    set('seekto', function (details) {
      if (details && typeof details.seekTime === 'number') {
        Player.seekTime(details.seekTime);
      }
    });
    set('previoustrack', function () { Player.skip(-(settings().passoVoltar || 15)); });
    set('nexttrack', function () { Player.skip(settings().passoAvancar || 15); });
  }

  // Chrome pausa utterances longas sozinho; resume() periódico mantém viva.
  function startKeepAlive() {
    stopKeepAlive();
    keepAliveInterval = setInterval(function () {
      if (synth && state.tocando && synth.speaking && !synth.paused) {
        try { synth.resume(); } catch (e) {}
      }
      flushListeningSeconds();
      atualizarPosicaoMedia();
    }, 5000);
  }
  function stopKeepAlive() {
    if (keepAliveInterval) clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }

  var fastEnds = 0;       // onend rápido demais seguidos (freio)
  var lastSaveAt = 0;     // throttle do saveProgress por frase
  function saveProgressThrottled() {
    var now = Date.now();
    if (now - lastSaveAt >= 5000) { lastSaveAt = now; saveProgress(); }
  }

  function isExpressiveId(id) {
    return /^voicestudio-/.test(String(id || ''));
  }
  function vozEscolhidaId() {
    var s = settings();
    // A seleção atual (vozPadrao) vence a voz antiga salva no livro:
    // escolher na tela de Vozes/player vale na hora, sem o livro
    // ressuscitar a voz anterior (ex.: Faber sobre a Dora padrão).
    // Só recurso futuro sem motor volta para a Dora; expressiva narra.
    var id = s.vozPadrao || (book && book.vozId) || 'kokoro:dora';
    return isExpressiveId(id) ? 'kokoro:dora' : id;
  }
  // Motor real por trás do id: expressivas (qwen:/vox:) rodam no
  // mesmo Kokoro das kokoro:* — falhar uma é falhar o motor inteiro,
  // nunca "continuar" com outra alias recém-resetada.
  function motorKey(id) {
    var prefixo = String(id || '').split(':')[0];
    return prefixo === 'piper' ? 'piper' : prefixo === 'online' ? 'online' : 'kokoro';
  }
  function vozCatalogoBaixada(id) {
    if (isOnlineRapida(id)) return onlineRapidoPermitido();
    if (A.PiperVoices && A.PiperVoices.isNeural(id)) {
      return A.PiperVoices.isDownloaded(id);
    }
    if (A.KokoroVoices && A.KokoroVoices.isKokoro(id)) {
      return A.KokoroVoices.isDownloaded();
    }
    return false;
  }
  function falhaExpirada(id) {
    if (failedNeuralVoices[id] && failedAte[id] && Date.now() > failedAte[id]) {
      delete failedNeuralVoices[id];
      delete failedAte[id];
    }
    var motor = 'motor:' + motorKey(id);
    if (failedNeuralMotors[motorKey(id)] && failedAte[motor] &&
        Date.now() > failedAte[motor]) {
      delete failedNeuralMotors[motorKey(id)];
      delete failedAte[motor];
    }
  }
  /* Vozes baixadas em ordem de preferência para assumir quando a
     escolhida falha/demora/ainda não baixou: Dora (padrão) e
     Marina (prioridade) primeiro, depois o resto do catálogo no
     mesmo motor, Piper por último. Piper só lidera como
     temporária enquanto o Kokoro aquece (prepararFallbackDownload). */
  function vozesCatalogoBaixadas() {
    var ids = [];
    ['kokoro:dora', 'vox:marina', 'kokoro:alex', 'kokoro:contador',
     'kokoro:mistura', 'kokoro:dora-personalizada',
     'qwen:sofia', 'qwen:nicolau', 'qwen:rafael', 'vox:rafael',
     'piper:faber', 'piper:cadu', 'piper:jeff', 'piper:edresson'].forEach(function (id) {
      falhaExpirada(id);
      if (vozCatalogoBaixada(id) && !failedNeuralVoices[id] &&
          !failedNeuralMotors[motorKey(id)]) ids.push(id);
    });
    return ids;
  }
  function nomeVozCatalogo(id) {
    var online = VOZES_ONLINE_RAPIDAS.filter(function (v) { return v.id === id; })[0];
    if (online) return online.nome;
    var listas = [];
    if (A.PiperVoices) listas = listas.concat(A.PiperVoices.list());
    if (A.KokoroVoices) listas = listas.concat(A.KokoroVoices.list());
    var v = listas.filter(function (x) { return x.id === id; })[0];
    return v ? String(v.nome).replace(/\s*\(neural\)\s*$/i, '') : 'outra voz baixada';
  }
  // Voz do catálogo escolhida mas ainda não baixada: se outra voz
  // do catálogo já está baixada, ela narra agora (com aviso), em
  // vez de o player ficar mudo ou cair direto para o navegador.
  // Sem nenhuma baixada, o play pede o download (catalogoSemDownload).
  function definirFallback(id, motivo, temporario) {
    fallbackVoiceId = id || '';
    fallbackMotivo = motivo || '';
    fallbackTemporario = !!temporario;
    fallbackAte = temporario ? Date.now() + 90000 : 0;
    if (id && motivo) {
      state.erro = motivo;
      if (onError) { try { onError(motivo); } catch (e) {} }
    }
  }
  function limparFallback() {
    fallbackVoiceId = '';
    fallbackMotivo = '';
    fallbackTemporario = false;
    fallbackAte = 0;
    fallbackExpiradoPara = '';
  }
  /* Prazo do fallback temporário é lido de verdade: aqueceu (flag
     interna ou motor já quente por outra rota, ex. amostra) volta
     para a escolhida na próxima frase; estourou fallbackAte sem
     aquecer, o temporário EXPIRA e vira declarado — segue na voz
     que está narrando, sem rearmar prazo/cadeia de aquecimento nem
     repetir o aviso a cada frase, e o próximo play tenta a
     escolhida de novo (play limpa o fallback). Só roda ao preparar
     frase nova, nunca no meio dela nem na retomada com offset. */
  function expirarFallbackTemporario() {
    if (!fallbackTemporario) return;
    var quente = !!warmNeuralMotors.kokoro ||
      !!(A.KokoroVoices && A.KokoroVoices.isWarm && A.KokoroVoices.isWarm());
    if (quente) {
      limparFallback();
      state.erro = '';
      return;
    }
    if (fallbackAte && Date.now() > fallbackAte) {
      fallbackExpiradoPara = vozEscolhidaId();
      fallbackTemporario = false;
      fallbackAte = 0;
      fallbackMotivo = nomeVozCatalogo(fallbackExpiradoPara) +
        ' não aqueceu neste aparelho agora; segui com ' +
        nomeVozCatalogo(fallbackVoiceId) +
        ' e tento a escolhida de novo no próximo play.';
      state.erro = fallbackMotivo;
    }
  }
  function prepararFallbackDownload() {
    expirarFallbackTemporario();
    var id = vozEscolhidaId();
    falhaExpirada(id);
    if (isOnlineRapida(id)) {
      if (onlineRapidoPermitido() && !failedNeuralVoices[id] &&
          Date.now() >= onlineBloqueadoAte) {
        if (!fallbackTemporario) limparFallback();
        return;
      }
      var locais = vozesCatalogoBaixadas();
      if (locais.length && fallbackVoiceId !== locais[0]) {
        definirFallback(locais[0], nomeVozCatalogo(id) +
          (!onlineRapidoPermitido() ? ' está desligada; continuei com '
            : Date.now() < onlineBloqueadoAte
              ? ' atingiu o limite do servidor agora; continuei com '
              : ' falhou agora; continuei com ') +
          nomeVozCatalogo(locais[0]) + ', baixada neste aparelho.');
      }
      return;
    }
    var ehCatalogo = (A.KokoroVoices && A.KokoroVoices.isKokoro(id)) ||
      (A.PiperVoices && A.PiperVoices.isNeural(id));
    if (!ehCatalogo) { limparFallback(); return; }
    if (vozCatalogoBaixada(id)) {
      if (failedNeuralVoices[id] || failedNeuralMotors[motorKey(id)]) {
        var outras = vozesCatalogoBaixadas();
        if (outras.length && fallbackVoiceId !== outras[0]) {
          definirFallback(outras[0], nomeVozCatalogo(id) +
            ' não conseguiu narrar agora; continuei com ' +
            nomeVozCatalogo(outras[0]) + '. Toco nela de novo no próximo play.');
        }
        return;
      }
      /* Som imediato SEM aposentar a escolhida: Kokoro frio (sessão
         ainda não criada) pode levar dezenas de segundos. Se há
         Piper baixada, ela começa já e o Kokoro aquece em fundo;
         pronto, a próxima frase volta para a Dora/Marina. Tier
         fraco NÃO entra aqui: aparelho fraco com Kokoro quente
         narra com a voz escolhida, só com pedaço/pré-busca maiores. */
      var kokoroFrio = motorKey(id) === 'kokoro' && A.KokoroVoices &&
        A.KokoroVoices.isWarm && !A.KokoroVoices.isWarm() &&
        !warmNeuralMotors.kokoro;
      var piperPronta = vozesCatalogoBaixadas().filter(function (x) {
        return motorKey(x) === 'piper';
      })[0];
      if (kokoroFrio && piperPronta) {
        /* Prazo já estourou para esta escolhida: fallback declarado
           segue narrando sem rearmar temporário/aquecimento/aviso. */
        if (fallbackExpiradoPara === id && fallbackVoiceId === piperPronta) {
          return;
        }
        if (!fallbackTemporario || fallbackVoiceId !== piperPronta) {
          definirFallback(piperPronta, nomeVozCatalogo(id) +
            ' está aquecendo neste aparelho; comecei já com ' +
            nomeVozCatalogo(piperPronta) +
            ' e volto para ela assim que estiver pronta.', true);
          if (A.KokoroVoices.ensureVoice) {
            var idAquecer = id;
            /* Espera a Piper firmar o ritmo antes de disputar CPU
               carregando 92 MB; prazo de 75s: se não aquecer,
               declara e segue na Piper até o próximo play tentar
               a escolhida de novo (nunca troca em silêncio). */
            setTimeout(function () {
              if (!fallbackTemporario) return;
              var prazo = new Promise(function (_, reject) {
                setTimeout(function () { reject(new Error('prazo')); }, 75000);
              });
              Promise.race([A.KokoroVoices.ensureVoice(idAquecer), prazo])
                .then(function () { warmNeuralMotors.kokoro = true; })
                .catch(function () {
                  if (fallbackTemporario) {
                    fallbackTemporario = false;
                    fallbackAte = 0;
                    fallbackExpiradoPara = idAquecer;
                    fallbackMotivo = nomeVozCatalogo(idAquecer) +
                      ' não aqueceu neste aparelho agora; segui com ' +
                      nomeVozCatalogo(fallbackVoiceId) +
                      ' e tento a escolhida de novo no próximo play.';
                    state.erro = fallbackMotivo;
                    emit();
                  }
                });
            }, 4000);
          }
        }
        return;
      }
      if (!fallbackTemporario) limparFallback();
      return;
    }
    if (fallbackVoiceId && vozCatalogoBaixada(fallbackVoiceId) &&
        !failedNeuralVoices[fallbackVoiceId]) return;
    var baixadas = vozesCatalogoBaixadas();
    if (!baixadas.length) return;
    definirFallback(baixadas[0], nomeVozCatalogo(id) +
      ' ainda não foi baixada neste aparelho; continuei com ' +
      nomeVozCatalogo(baixadas[0]) +
      ', que já está baixada. Baixe a escolhida em Vozes quando quiser.');
  }
  function catalogoSemDownload() {
    var id = vozEscolhidaId();
    if (isOnlineRapida(id) && !onlineRapidoPermitido() &&
        !vozesCatalogoBaixadas().length) {
      return 'O processamento rápido online está desligado. Ligue em Vozes ' +
        'se concordar em enviar o texto narrado ao servidor, ou baixe uma voz local.';
    }
    if (vozesCatalogoBaixadas().length) return '';
    if (A.KokoroVoices && A.KokoroVoices.isKokoro(id) &&
        A.KokoroVoices.suportado() && !A.KokoroVoices.isDownloaded()) {
      return 'A Dora e as vozes do catálogo ainda não foram baixadas neste ' +
        'aparelho. Abra Vozes e baixe uma vez, de preferência no Wi-Fi.';
    }
    if (A.PiperVoices && A.PiperVoices.isNeural(id) &&
        !A.PiperVoices.isDownloaded(id)) {
      return 'A voz escolhida ainda não foi baixada neste aparelho. ' +
        'Abra Vozes e baixe uma vez, de preferência no Wi-Fi.';
    }
    return '';
  }
  function neuralVoiceId() {
    /* Autoplay recusado NÃO aposenta a voz neural: pausa honesta e
       o próximo toque (gesto) retoma na mesma voz. */
    if (fallbackVoiceId && vozCatalogoBaixada(fallbackVoiceId) &&
        !failedNeuralVoices[fallbackVoiceId]) return fallbackVoiceId;
    var id = vozEscolhidaId();
    falhaExpirada(id);
    if (failedNeuralVoices[id]) return '';
    return vozCatalogoBaixada(id) ? id : '';
  }
  /* Processamento online com fila e concorrência limitada (2 em
     voo), prioridade para o pedaço atual, timeout por tamanho,
     uma repetição com espera em falha transitória e respeito ao
     429 (Retry-After). Sem isso, pré-busca+pré-gerar+amostra
     disparavam dezenas de chamadas e fragmentavam o livro. */
  function sintetizarOnlineRapida(id, text, speed, opcoes) {
    opcoes = opcoes || {};
    if (!onlineRapidoPermitido()) {
      return Promise.reject(new Error('processamento online desligado'));
    }
    return new Promise(function (resolve, reject) {
      onlineFila.push({ id: id, text: text, speed: speed,
        prioridade: opcoes.prioridade || 0, origem: opcoes.origem || 'play',
        resolve: resolve, reject: reject, seq: Date.now() + Math.random() });
      onlineFila.sort(function (a, b) {
        return b.prioridade - a.prioridade || a.seq - b.seq;
      });
      processarFilaOnline();
    });
  }
  function processarFilaOnline() {
    while (onlineAtivas < 2 && onlineFila.length) {
      var item = onlineFila.shift();
      onlineAtivas++;
      executarOnline(item, 0).then(item.resolve, item.reject)
        .then(function () { onlineAtivas--; processarFilaOnline(); });
    }
  }
  function cancelarOnline(origens) {
    onlineFila = onlineFila.filter(function (item) {
      if (origens.indexOf(item.origem) >= 0) {
        item.reject(new Error('Síntese cancelada.'));
        return false;
      }
      return true;
    });
    origens.forEach(function (origem) {
      /* Marca o item ANTES de abortar: sem isso o catch via
         AbortError como falha transitória e o retry ressuscitava
         a síntese cancelada (cancelar preparação online gerava
         os trechos em voo de novo). */
      var emVoo = onlineEmVoo[origem];
      if (emVoo) emVoo.forEach(function (item) {
        item.canceladoOnline = true;
      });
      var conjunto = onlineAbortos[origem];
      if (conjunto) conjunto.forEach(function (c) { try { c.abort(); } catch (e) {} });
    });
  }
  function executarOnline(item, tentativa) {
    var controle = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var conjunto = onlineAbortos[item.origem] ||
      (onlineAbortos[item.origem] = new Set());
    if (controle) conjunto.add(controle);
    var emVoo = onlineEmVoo[item.origem] ||
      (onlineEmVoo[item.origem] = new Set());
    emVoo.add(item);
    var limiteMs = Math.min(30000, 12000 + item.text.length * 12);
    var timer = controle ? setTimeout(function () { controle.abort(); }, limiteMs) : null;
    function limpar() {
      if (timer) clearTimeout(timer);
      if (controle) conjunto.delete(controle);
      /* emVoo só sai no fim (inclusive espera do retry): cancelar
         durante a espera precisa marcar o item. */
    }
    return fetch('/.netlify/functions/tts-rapido', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
        'X-Audiolivros-Consentimento': 'online-rapido' },
      body: JSON.stringify({ texto: item.text, voz: item.id,
        velocidade: velocidadeAssada(item.speed) }),
      signal: controle ? controle.signal : undefined
    }).then(function (r) {
      limpar();
      if (r.status === 429) {
        var espera = Number(r.headers && r.headers.get &&
          r.headers.get('Retry-After')) || 30;
        onlineBloqueadoAte = Date.now() + Math.min(300, espera) * 1000;
        throw new Error('voz online no limite do servidor');
      }
      if (!r.ok) throw new Error('voz online indisponível (' + r.status + ')');
      return r.blob();
    }).then(function (blob) {
      if (!blob || blob.size < 512 || blob.size > 8 * 1024 * 1024) {
        throw new Error('voz online devolveu áudio inválido');
      }
      return blob;
    }).catch(function (e) {
      limpar();
      var cancelada = item.canceladoOnline ||
        (e && (e.name === 'AbortError') &&
        item.origem !== 'play' && tentativa > 0);
      if (tentativa === 0 && !cancelada &&
          !/limite do servidor|cancelada/i.test(
          String((e && e.message) || '')) && onlineRapidoPermitido()) {
        return new Promise(function (resolve) { setTimeout(resolve, 700); })
          .then(function () {
            if (item.canceladoOnline) {
              throw new Error('Síntese cancelada.');
            }
            return executarOnline(item, 1);
          });
      }
      throw cancelada ? new Error('Síntese cancelada.') : e;
    }).then(function (blob) {
      emVoo.delete(item);
      return blob;
    }, function (e) {
      emVoo.delete(item);
      throw e;
    });
  }
  function sintetizarNeural(id, text, speed, opcoes) {
    opcoes = opcoes || {};
    if (isOnlineRapida(id)) return sintetizarOnlineRapida(id, text, speed, opcoes);
    if (A.KokoroVoices && A.KokoroVoices.isKokoro(id)) {
      return A.KokoroVoices.synthesize(id, text, speed, opcoes);
    }
    return A.PiperVoices.synthesize(id, text, speed, opcoes);
  }
  function resetNeuralMotor(id, motivo) {
    warmNeuralMotors[motorKey(id)] = false;
    if (isOnlineRapida(id)) return;
    var motor = A.KokoroVoices && A.KokoroVoices.isKokoro(id)
      ? A.KokoroVoices : A.PiperVoices;
    if (motor && motor.reset) {
      try { motor.reset(motivo); } catch (e) {}
    }
  }
  /* Áudio guardado comprimido (Opus/Ogg via WebCodecs): WAV de um
     livro inteiro passa de 5 GB e o botão de preparar livro ficava
     desabilitado; Opus a 32 kbps é ~12x menor e o Chrome Android
     codifica/decodifica/toca nativamente. Sem WebCodecs Opus, o
     WAV segue e a preparação anda em partes retomáveis. */
  var opusSuporte = null; // null=não sondado, true/false
  var opusSonda = null;
  function sondarOpus() {
    if (opusSuporte != null) return Promise.resolve(opusSuporte);
    if (opusSonda) return opusSonda;
    if (typeof AudioEncoder === 'undefined' ||
        typeof AudioData === 'undefined' ||
        !AudioEncoder.isConfigSupported) {
      opusSuporte = false;
      return Promise.resolve(false);
    }
    opusSonda = AudioEncoder.isConfigSupported({
      codec: 'opus', sampleRate: 24000, numberOfChannels: 1,
      bitrate: 32000
    }).then(function (r) {
      opusSuporte = !!(r && r.supported);
      return opusSuporte;
    }).catch(function () { opusSuporte = false; return false; });
    return opusSonda;
  }
  var oggCrcTabela = null;
  function oggCrc(bytes) {
    if (!oggCrcTabela) {
      oggCrcTabela = new Uint32Array(256);
      for (var i = 0; i < 256; i++) {
        var r = i << 24;
        for (var j = 0; j < 8; j++) {
          r = (r & 0x80000000) ? ((r << 1) ^ 0x04c11db7) : (r << 1);
        }
        oggCrcTabela[i] = r >>> 0;
      }
    }
    var crc = 0;
    for (var k = 0; k < bytes.length; k++) {
      crc = ((crc << 8) ^ oggCrcTabela[((crc >>> 24) ^ bytes[k]) & 0xff]) >>> 0;
    }
    return crc >>> 0;
  }
  function oggPagina(serial, seq, granule, tipo, pacotes) {
    var segmentos = [];
    var corpo = 0;
    pacotes.forEach(function (p) {
      var n = p.length;
      while (n >= 255) { segmentos.push(255); n -= 255; }
      segmentos.push(n);
      corpo += p.length;
    });
    var pagina = new Uint8Array(27 + segmentos.length + corpo);
    var v = new DataView(pagina.buffer);
    pagina.set([0x4f, 0x67, 0x67, 0x53, 0, tipo], 0); // OggS, v0, tipo
    v.setUint32(6, granule >>> 0, true);
    v.setUint32(10, Math.floor(granule / 4294967296), true);
    v.setUint32(14, serial >>> 0, true);
    v.setUint32(18, seq >>> 0, true);
    pagina[26] = segmentos.length;
    pagina.set(segmentos, 27);
    var pos = 27 + segmentos.length;
    pacotes.forEach(function (p) { pagina.set(p, pos); pos += p.length; });
    v.setUint32(22, oggCrc(pagina), true);
    return pagina;
  }
  function muxOggOpus(pacotes, sampleRateOrigem) {
    var serial = 0x41554449; // 'AUDI'
    var paginas = [];
    var head = new Uint8Array(19);
    var hv = new DataView(head.buffer);
    head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0);
    head[8] = 1; head[9] = 1; // versão, canais
    hv.setUint16(10, 312, true); // pre-skip
    hv.setUint32(12, sampleRateOrigem || 24000, true);
    hv.setInt16(16, 0, true); head[18] = 0;
    paginas.push(oggPagina(serial, 0, 0, 2, [head]));
    var vendor = new TextEncoder().encode('Audiolivros');
    var tags = new Uint8Array(8 + 4 + vendor.length + 4);
    var tv = new DataView(tags.buffer);
    tags.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
    tv.setUint32(8, vendor.length, true);
    tags.set(vendor, 12);
    tv.setUint32(12 + vendor.length, 0, true);
    paginas.push(oggPagina(serial, 1, 0, 0, [tags]));
    var seq = 2, granule = 312, lote = [], loteBytes = 0, loteSegs = 0;
    function fecharLote(ultima) {
      if (!lote.length) return;
      paginas.push(oggPagina(serial, seq++, granule, ultima ? 4 : 0, lote));
      lote = []; loteBytes = 0; loteSegs = 0;
    }
    pacotes.forEach(function (p, i) {
      var segs = Math.floor(p.dados.length / 255) + 1;
      if (lote.length && (loteSegs + segs > 255 || loteBytes > 60000)) {
        fecharLote(false);
      }
      lote.push(p.dados);
      loteBytes += p.dados.length;
      loteSegs += segs;
      granule += Math.round((p.duracaoUs || 20000) * 48 / 1000);
      if (i === pacotes.length - 1) fecharLote(true);
    });
    var total = paginas.reduce(function (x, p) { return x + p.length; }, 0);
    var saida = new Uint8Array(total), pos = 0;
    paginas.forEach(function (p) { saida.set(p, pos); pos += p.length; });
    return new Blob([saida], { type: 'audio/ogg; codecs=opus' });
  }
  var ctxDecodeAudio = null;
  function decodificarParaMono24k(blob) {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC || typeof OfflineAudioContext === 'undefined') {
      return Promise.reject(new Error('sem decodificador'));
    }
    if (!ctxDecodeAudio) ctxDecodeAudio = new AC();
    return blob.arrayBuffer().then(function (buf) {
      return ctxDecodeAudio.decodeAudioData(buf);
    }).then(function (audio) {
      var frames = Math.max(1, Math.ceil(audio.duration * 24000));
      var off = new OfflineAudioContext(1, frames, 24000);
      var fonte = off.createBufferSource();
      fonte.buffer = audio;
      fonte.connect(off.destination);
      fonte.start();
      return off.startRendering();
    }).then(function (render) {
      return { amostras: render.getChannelData(0).slice(),
        sampleRate: 24000, duracao: render.duration };
    });
  }
  function codificarOpus(blob) {
    return sondarOpus().then(function (ok) {
      if (!ok) return null;
      return decodificarParaMono24k(blob).then(function (pcm) {
        return new Promise(function (resolve, reject) {
          var pacotes = [], erro = null;
          var encoder = new AudioEncoder({
            output: function (chunk) {
              var dados = new Uint8Array(chunk.byteLength);
              chunk.copyTo(dados);
              pacotes.push({ dados: dados,
                duracaoUs: chunk.duration || 20000 });
            },
            error: function (e) { erro = e; }
          });
          try {
            encoder.configure({ codec: 'opus', sampleRate: 24000,
              numberOfChannels: 1, bitrate: 32000,
              opus: { frameDuration: 20000 } });
            var quadro = 480; // 20ms a 24kHz
            for (var i = 0; i < pcm.amostras.length; i += quadro) {
              var fatia = pcm.amostras.subarray(i,
                Math.min(pcm.amostras.length, i + quadro));
              var dado = new AudioData({
                format: 'f32-planar', sampleRate: 24000,
                numberOfFrames: fatia.length, numberOfChannels: 1,
                timestamp: Math.round(i / 24000 * 1000000),
                data: fatia
              });
              encoder.encode(dado);
              dado.close();
            }
          } catch (e) { reject(e); return; }
          encoder.flush().then(function () {
            try { encoder.close(); } catch (e) {}
            if (erro) reject(erro);
            else if (!pacotes.length) reject(new Error('Opus vazio'));
            else resolve(muxOggOpus(pacotes, 24000));
          }, reject);
        });
      });
    });
  }
  /* Comprime o que vai para o cache; se qualquer passo falhar,
     devolve o original (nunca perde o áudio por causa do formato). */
  function comprimirParaCache(blob) {
    if (!blob || !blob.size) return Promise.resolve(blob);
    if (/opus|ogg|mpeg|mp3|mp4|aac/i.test(blob.type || '')) {
      return Promise.resolve(blob);
    }
    return codificarOpus(blob).then(function (opus) {
      if (opus && opus.size && opus.size < blob.size) {
        opus.__formato = 'opus';
        return opus;
      }
      return blob;
    }).catch(function () { return blob; });
  }
  function neuralSpeed() { return velocidadeAssada(); }
  /* Blob de um pedaço: Colab (qualquer velocidade) -> cache da
     velocidade assada -> cache assado a 1× (playbackRate ajusta)
     -> legado v1 -> sintetiza. Gravar no cache é aguardado e o
     resultado diz se ficou guardado (__cacheOk), p/ pré-gerar
     não fingir sucesso. RTF só de motor quente, sem fila/cache. */
  function neuralBlob(cap, fra, pedaco, text, vozId, opcoes) {
    opcoes = opcoes || {};
    /* Preparação gera na velocidade assada DO JOB (persistida no
       checkpoint): trocar a velocidade no meio/após reload não
       muda a chave do cache nem ressintetiza o já guardado. */
    var assada = typeof opcoes.assada === 'number'
      ? opcoes.assada : velocidadeAssada();
    var key = vozId + '|' + assada.toFixed(2) + '|' + text;
    if (neuralCache.has(key)) return neuralCache.get(key);
    function metaCacheAtual() {
      return { livroId: opcoes.livroId != null ? opcoes.livroId
          : (state.bookId != null ? state.bookId : (book ? book.id : null)),
        capitulo: cap, marcado: !!opcoes.marcado };
    }
    var promise = Promise.all([
      chaveColab(vozId, text), chaveAudio(vozId, assada, text),
      assada !== 1 ? chaveAudio(vozId, 1, text) : Promise.resolve('')
    ]).then(function (chaves) {
      var chaveColabAtual = chaves[0], chaveAtual = chaves[1], chaveUm = chaves[2];
      return audioCacheLerChave(AUDIO_CACHE, chaveColabAtual).then(function (colab) {
        if (colab && colab.size) {
          colab.__rateBase = 1; colab.__cacheOk = true; colab.__colab = true;
          colab.__cacheHit = true;
          adotarMetaCache(AUDIO_CACHE, chaveColabAtual, metaCacheAtual());
          return colab;
        }
        return audioCacheLerChave(AUDIO_CACHE, chaveAtual).then(function (guardado) {
          if (guardado && guardado.size) {
            guardado.__rateBase = assada; guardado.__cacheOk = true;
            guardado.__cacheHit = true;
            adotarMetaCache(AUDIO_CACHE, chaveAtual, metaCacheAtual());
            return guardado;
          }
          var lerUm = chaveUm
            ? audioCacheLerChave(AUDIO_CACHE, chaveUm)
            : Promise.resolve(null);
          return lerUm.then(function (aUm) {
            if (aUm && aUm.size) {
              aUm.__rateBase = 1; aUm.__cacheOk = true; aUm.__cacheHit = true;
              adotarMetaCache(AUDIO_CACHE, chaveUm, metaCacheAtual());
              return aUm;
            }
            var legado = hashTexto(vozId + '|' + assada.toFixed(2) + '|' + text);
            var legadoUm = hashTexto(vozId + '|1.00|' + text);
            return audioCacheLerChave(AUDIO_CACHE_LEGADO, legado)
              .then(function (velho) {
                if (velho && velho.size) {
                  velho.__rateBase = assada; velho.__cacheOk = true;
                  velho.__cacheHit = true;
                  audioCacheGravar(chaveAtual, velho, metaCacheAtual()); // migra p/ v2
                  return velho;
                }
                return audioCacheLerChave(AUDIO_CACHE_LEGADO, legadoUm)
                  .then(function (velhoUm) {
                    if (velhoUm && velhoUm.size) {
                      velhoUm.__rateBase = 1; velhoUm.__cacheOk = true;
                      velhoUm.__cacheHit = true;
                      audioCacheGravar(chaveColabAtual, velhoUm, metaCacheAtual());
                      return velhoUm;
                    }
                    var motor = motorKey(vozId);
                    var quenteAntes = !!warmNeuralMotors[motor] ||
                      (motor === 'kokoro' && A.KokoroVoices &&
                        A.KokoroVoices.isWarm && A.KokoroVoices.isWarm()) ||
                      (motor === 'piper' && A.PiperVoices &&
                        A.PiperVoices.isWarm && A.PiperVoices.isWarm(vozId));
                    var inicio = Date.now();
                    return sintetizarNeural(vozId, text, assada, opcoes)
                      .then(function (blob) {
                        if (motor !== 'online') {
                          var msSintese = blob.__diag
                            ? (blob.__diag.msFonemizar || 0) +
                              (blob.__diag.msInferir || 0)
                            : Date.now() - inicio;
                          registrarRtf(motor, msSintese,
                            text.length, quenteAntes);
                          warmNeuralMotors[motor] = true;
                        }
                        blob.__rateBase = assada;
                        blob.__cacheHit = false;
                        return comprimirParaCache(blob).then(function (guardavel) {
                        guardavel.__rateBase = assada;
                        guardavel.__cacheHit = false;
                        if (blob.__diag) guardavel.__diag = blob.__diag;
                        blob = guardavel;
                        var gravar = audioCacheGravar(chaveAtual, blob, metaCacheAtual());
                        if (opcoes.origem === 'pregerar' ||
                            opcoes.origem === 'aquecer') {
                          return gravar.then(function (ok) {
                            blob.__cacheOk = ok;
                            return blob;
                          });
                        }
                        /* Play/prefetch: som não espera a gravação. */
                        blob.__cachePromise = gravar;
                        gravar.then(function (ok) { blob.__cacheOk = ok; })
                          .catch(function () {});
                        blob.__cacheOk = false;
                        return blob;
                        });
                      });
                  });
              });
          });
        });
      });
    });
    promise.then(function () { neuralProntos.add(key); },
      function () { neuralCache.delete(key); neuralProntos.delete(key); });
    neuralCache.set(key, promise);
    if (neuralCache.size > 64) {
      var primeira = neuralCache.keys().next().value;
      if (primeira !== key) {
        neuralCache.delete(primeira);
        neuralProntos.delete(primeira);
      }
    }
    return promise;
  }
  /* Cancela só o que está NA FILA (nunca o pedaço em síntese, que
     termina e entra no cache/aquece o motor). Filtro por origem e
     prioridade: pause cancela pré-busca/aquecimento, não pré-gerar
     explícito; troca de voz cancela fila da voz antiga. */
  function cancelQueuedMotors(opcoes) {
    opcoes = opcoes || { origens: ['prefetch', 'aquecer'] };
    try {
      if (A.KokoroVoices && A.KokoroVoices.cancelQueued) {
        A.KokoroVoices.cancelQueued(opcoes);
      }
    } catch (e) {}
    try {
      if (A.PiperVoices && A.PiperVoices.cancelQueued) {
        A.PiperVoices.cancelQueued(opcoes);
      }
    } catch (e) {}
    if (opcoes.origens) cancelarOnline(opcoes.origens);
  }
  function offsetAtualChars() {
    if (neuralAtual && neuralAtual.audio && neuralAtual.audio.duration > 0) {
      var antes = 0;
      for (var i = 0; i < neuralAtual.indice; i++) {
        antes += neuralAtual.pedacos[i].length + 1;
      }
      var pedaco = neuralAtual.pedacos[neuralAtual.indice] || '';
      /* offsetFrac cobre o seek proporcional ainda sem metadata:
         currentTime=0 não pode apagar o ponto do skip/seek. */
      var frac = Math.max(
        Math.min(1, neuralAtual.audio.currentTime / neuralAtual.audio.duration),
        neuralAtual.offsetFrac || 0);
      return antes + pedaco.length * frac;
    }
    if (pausaRetomavel && pausaRetomavel.cap === state.capitulo &&
        pausaRetomavel.fra === state.frase) {
      return pausaRetomavel.offsetChars || 0;
    }
    if (webspeechAtual && state.tocando) {
      var decorrido = (Date.now() - webspeechAtual.inicio) / 1000;
      return Math.min(webspeechAtual.texto.length,
        (webspeechAtual.inicioChars || 0) +
        decorrido * CHARS_PER_SECOND * webspeechAtual.rate);
    }
    /* Seek/skip pausado (ou ainda gerando o pedaço do ponto): o
       pendente é o offset atual, para skips seguidos acumularem e
       a posição na tela refletir antes do play. */
    if (inicioPendente && inicioPendente.cap === state.capitulo &&
        inicioPendente.fra === state.frase) {
      return inicioPendente.chars || 0;
    }
    return 0;
  }
  function registrarInicioPendente(chars) {
    var n = Math.floor(Number(chars) || 0);
    inicioPendente = n > 0
      ? { cap: state.capitulo, fra: state.frase, chars: n } : null;
  }
  function consumirInicioPendente() {
    var pendente = inicioPendente;
    inicioPendente = null;
    return pendente && pendente.cap === state.capitulo &&
      pendente.fra === state.frase ? pendente.chars : 0;
  }

  function clearNeuralWatchdog() {
    if (neuralWatchdog) clearTimeout(neuralWatchdog);
    neuralWatchdog = null;
  }
  /* Um único <audio>, desbloqueado no gesto do toque (play/trocar
     voz). Criar o elemento só depois da síntese assíncrona fazia o
     Chrome Android recusar o play em alguns casos: player mudo com
     cara de tocando. */
  var SILENCIO_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
  function unlockNeuralAudio() {
    if (neuralAudio && audioUnlocked) return neuralAudio;
    if (typeof Audio === 'undefined') return null;
    if (!neuralAudio) neuralAudio = new Audio();
    if (!neuralAudio.paused && neuralUrl) return neuralAudio;
    try {
      neuralAudio.src = SILENCIO_WAV;
      audioUnlocked = true;
      var p = neuralAudio.play();
      if (p && p.then) {
        p.then(function () {
          if (neuralAudio && !neuralUrl) {
            neuralAudio.pause();
            try { neuralAudio.removeAttribute('src'); neuralAudio.load(); } catch (e) {}
          }
        }).catch(function () {});
      }
    } catch (e) { /* o play real avisa/fallback se falhar */ }
    return neuralAudio;
  }
  function stopNeuralAudio() {
    clearNeuralWatchdog();
    if (neuralAudio) {
      try { neuralAudio.pause(); } catch (e) {}
      neuralAudio.onended = null;
      neuralAudio.onerror = null;
      neuralAudio.onplaying = null;
      try {
        neuralAudio.removeAttribute('src');
        neuralAudio.load();
      } catch (e) {}
    }
    if (neuralUrl) { try { URL.revokeObjectURL(neuralUrl); } catch (e) {} neuralUrl = ''; }
  }
  /* Pedaços: primeiro curto (som rápido), resto maior (cada chamada
     paga fonemização; pedaço miúdo fazia a geração perder para a
     reprodução = engasgo). Corte prefere fim de frase na janela
     final do limite, rabo miúdo funde no pedaço anterior e online
     usa pedaço grande (menos chamadas/fragmentação do livro). */
  function splitNeuralText(text, vozId) {
    var limpo = String(text || '').replace(/\s+/g, ' ').trim();
    if (!limpo) return [];
    var tier = isOnlineRapida(vozId)
      ? { primeiro: 500, resto: 1150, prefetch: 2 } : tierAparelho();
    var pedacos = [];
    var resto = limpo;
    while (resto.length > (pedacos.length ? tier.resto : tier.primeiro)) {
      var limite = pedacos.length ? tier.resto : tier.primeiro;
      var janelaMin = Math.floor(limite * 0.55);
      var corte = -1;
      ['. ', '! ', '? ', '… ', '; ', ': ', ', '].forEach(function (sep) {
        var i = resto.lastIndexOf(sep, limite);
        if (i >= janelaMin && i + sep.length - 1 > corte) {
          corte = i + sep.length - 1;
        }
      });
      if (corte < janelaMin) {
        var espaco = resto.lastIndexOf(' ', limite);
        corte = espaco >= janelaMin ? espaco : limite;
      }
      pedacos.push(resto.slice(0, corte + 1).trim());
      resto = resto.slice(corte + 1).trim();
    }
    if (resto) {
      if (pedacos.length > 1 && resto.length < 35 &&
          pedacos[pedacos.length - 1].length + resto.length + 1 <= tier.resto) {
        pedacos[pedacos.length - 1] += ' ' + resto;
      } else pedacos.push(resto);
    }
    return pedacos.filter(Boolean);
  }
  function speakNeural(text, ch, gen, opcoes) {
    opcoes = opcoes || {};
    var vozDaFrase = neuralVoiceId();
    var cap = state.capitulo;
    var fra = state.frase;
    var pedacos = opcoes.pedacos || splitNeuralText(text, vozDaFrase);
    var indiceInicial = opcoes.indice || 0;
    /* inicioChars (seek/skip, inclusive o feito pausado) vale no
       neural também: começa no pedaço que contém o ponto, com seek
       proporcional dentro dele — sem ressintetizar texto cortado e
       sem reler a frase do começo. Retomada com pedaços prontos já
       traz indice/offset próprios e não passa por aqui. */
    var inicioCharsAlvo = !opcoes.pedacos && opcoes.inicioChars > 0
      ? Math.min(Math.floor(opcoes.inicioChars), Math.max(0, text.length - 1))
      : 0;
    var offsetFracInicial = 0;
    if (inicioCharsAlvo > 0) {
      var acumuladoPedacos = 0;
      for (var pi = 0; pi < pedacos.length; pi++) {
        if (inicioCharsAlvo < acumuladoPedacos + pedacos[pi].length) {
          indiceInicial = pi;
          offsetFracInicial = pedacos[pi].length
            ? (inicioCharsAlvo - acumuladoPedacos) / pedacos[pi].length : 0;
          break;
        }
        acumuladoPedacos += pedacos[pi].length + 1;
      }
    }
    if (!pedacos.length) { advanceChapterOrFinish(); return; }
    state.tocando = true;
    state.gerando = true;
    if (!state.gerandoDesde) state.gerandoDesde = Date.now();
    var inicioPlay = Date.now();
    startGerandoTicker();
    emit();
    updateMediaSession();

    function prefetchProximo(indice) {
      var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
      /* Janela contínua por chars (~1.500, ~100s de áudio) atravessando
         frases e capítulo: prefetch de 2-4 pedaços drenava e a frase
         11 esperava síntese serial (print 01/01). Online mantém teto
         curto e só com consentimento (sintetizarNeural rejeita sem). */
      var limiteChars = isOnlineRapida(vozDaFrase) ? 500 : 1500;
      var chars = 0;
      function enfileirar(c, f, i, textoPedaco) {
        if (chars >= limiteChars) return;
        chars += textoPedaco.length;
        neuralBlob(c, f, i, textoPedaco, vozDaFrase,
          { prioridade: 1, origem: 'prefetch' }).catch(function () {});
      }
      for (var d = indice + 1; d < pedacos.length; d++) {
        enfileirar(cap, fra, d, pedacos[d]);
      }
      var c = cap, f = fra + 1;
      while (chars < limiteChars && c < chapters.length) {
        if (c !== cap && decisaoCapitulo(c, false) === 'pular') {
          c++; f = 0; continue;
        }
        var frasesCap = (chapters[c] && chapters[c].frases) || [];
        while (chars < limiteChars && f < frasesCap.length) {
          var texto = prepared.get(c + ':' + f) || normalize(frasesCap[f]);
          if (texto && /[A-Za-zÀ-ÿ0-9]/.test(texto)) {
            var ps = splitNeuralText(texto, vozDaFrase);
            for (var q = 0; q < ps.length && chars < limiteChars; q++) {
              enfileirar(c, f, q, ps[q]);
            }
          }
          f++;
        }
        c++; f = 0;
      }
    }

    function tocarBlob(indice, blob, urlPronta, offsetSegundos, offsetFrac) {
      watchdogReinicios = 0; // som chegou: próximo travamento ganha reset novo
      if (/está aquecendo/.test(state.erro || '')) state.erro = '';
      state.gerando = false;
      state.gerandoDesde = 0;
      var audio = unlockNeuralAudio() || new Audio();
      neuralAudio = audio;
      if (neuralUrl && neuralUrl !== urlPronta) {
        try { URL.revokeObjectURL(neuralUrl); } catch (e) {}
      }
      neuralUrl = urlPronta || URL.createObjectURL(blob);
      try { audio.preload = 'auto'; } catch (e) {}
      if (audio.src !== neuralUrl) audio.src = neuralUrl;
      audio.volume = sleepVolume();
      try { audio.preservesPitch = true; } catch (e) {}
      audio.playbackRate = taxaReproducao(blob);
      if (offsetSegundos > 0) {
        try { audio.currentTime = offsetSegundos; } catch (e) {}
      } else if (offsetFrac > 0) {
        /* Seek proporcional do skip/seek: a duração só existe com
           metadata; até lá o ponto fica em neuralAtual.offsetFrac. */
        var aplicarOffsetFrac = function () {
          if (audio.duration > 0) {
            try { audio.currentTime = offsetFrac * audio.duration; }
            catch (e) {}
          }
        };
        if (audio.duration > 0) aplicarOffsetFrac();
        else if (audio.addEventListener) {
          audio.addEventListener('loadedmetadata', aplicarOffsetFrac,
            { once: true });
        }
      }
      neuralAtual = { cap: cap, fra: fra, indice: indice, pedacos: pedacos,
        texto: text, vozId: vozDaFrase, audio: audio, blob: blob,
        url: neuralUrl, offsetFrac: offsetSegundos > 0 ? 0 : (offsetFrac || 0) };
      if (inicioPendente && inicioPendente.cap === cap &&
          inicioPendente.fra === fra) {
        inicioPendente = null; // o áudio atual já carrega o ponto
      }
      audio.onplaying = function () {
        if (gen !== generation) return;
        clearNeuralWatchdog();
        if (motorKey(vozDaFrase) !== 'online') {
          warmNeuralMotors[motorKey(vozDaFrase)] = true;
        }
        if (indice === indiceInicial && !opcoes.retomada) {
          state.primeiroSomMs = Date.now() - inicioPlay;
          try {
            localStorage.setItem('audiolivros_primeiro_som',
              JSON.stringify({ ms: state.primeiroSomMs, voz: vozDaFrase,
                em: Date.now() }));
          } catch (e) {}
        }
        if (!speakingSince) speakingSince = Date.now();
        atualizarPosicaoMedia();
        emit();
      };
      audio.onended = function () {
        if (gen !== generation || !state.tocando) return;
        clearNeuralWatchdog();
        if (indice + 1 < pedacos.length) { tocarPedaco(indice + 1); return; }
        neuralAtual = null;
        consecutiveErrors = 0;
        state.frase++;
        saveProgressThrottled();
        if (state.frase >= ch.frases.length) advanceChapterOrFinish();
        else { emit(); speakCurrent(); }
      };
      audio.onerror = function () {
        if (gen !== generation || !state.tocando) return;
        neuralFallback('O áudio de ' + nomeVozCatalogo(vozDaFrase) +
          ' não tocou nesta frase.', vozDaFrase, true);
      };
      var playPromise;
      try { playPromise = audio.play(); } catch (e) { playPromise = Promise.reject(e); }
      prefetchProximo(indice);
      if (playPromise && playPromise.catch) {
        playPromise.catch(function (e) {
          if (gen !== generation) return;
          if (e && e.name === 'NotAllowedError') {
            /* Autoplay recusado: pausa honesta na MESMA voz/frase,
               com offset guardado. O próximo toque retoma daqui;
               nada de cair para o navegador para sempre. */
            autoplayBlocked = true;
            cancelQueuedMotors({ origens: ['prefetch', 'aquecer'] });
            pausaRetomavel = { cap: cap, fra: fra, indice: indice,
              pedacos: pedacos, texto: text, vozId: vozDaFrase,
              blob: blob, url: neuralUrl, offsetSegundos: audio.currentTime || 0,
              offsetFrac: neuralAtual ? (neuralAtual.offsetFrac || 0) : 0,
              offsetChars: offsetAtualChars() };
            state.tocando = false;
            state.gerando = false;
            state.erro = 'O navegador recusou o som automático. ' +
              'Toque em tocar para ouvir com ' + nomeVozCatalogo(vozDaFrase) + '.';
            flushListeningSeconds();
            updateMediaSession();
            emit();
            if (onError) { try { onError(state.erro); } catch (err) {} }
            return;
          }
          if (!state.tocando) return;
          neuralFallback('O áudio de ' + nomeVozCatalogo(vozDaFrase) +
            ' não tocou nesta frase.', vozDaFrase, true);
        });
      }
    }

    function tocarPedaco(indice) {
      if (gen !== generation || !state.tocando) return;
      /* Próximo já prefetched/pronto: troca direta no mesmo
         elemento, sem piscar "gerando" entre pedaços (buffer
         contínuo de ~1.500 chars já cobre 15-30s+). */
      var chavePronta = vozDaFrase + '|' +
        velocidadeAssada().toFixed(2) + '|' + pedacos[indice];
      if (!neuralProntos.has(chavePronta)) {
        state.gerando = true;
        if (!state.gerandoDesde) state.gerandoDesde = Date.now();
        emit();
      }
      clearNeuralWatchdog();
      var motorDaFrase = motorKey(vozDaFrase);
      var quente = !!warmNeuralMotors[motorDaFrase] ||
        (motorDaFrase === 'kokoro' && A.KokoroVoices &&
          A.KokoroVoices.isWarm && A.KokoroVoices.isWarm()) ||
        (motorDaFrase === 'piper' && A.PiperVoices &&
          A.PiperVoices.isWarm && A.PiperVoices.isWarm(vozDaFrase));
      var rtf = rtfGuardado(motorDaFrase) || 30;
      /* Orçamento de silêncio pelo tamanho/RTF, curto de propósito:
         trocar de voz e ficar "processando" 20-60s é o defeito
         relatado no aparelho. Estourou: outra voz assume
         TEMPORARIAMENTE; sem alternativa, o motor é reiniciado e a
         frase tenta de novo uma vez, com aviso. Nunca espera sem
         prazo nem pausa muda em silêncio. */
      /* Frio Kokoro: abrir sessão de 92 MB no POCO passa de 40s;
         watchdog menor que o prazo do init (90s) aposentava a Dora
         antes dela terminar de aquecer e caía p/ o navegador
         (print 01/01). Frio espera o init + a frase, declarado. */
      if (!quente && motorDaFrase === 'kokoro') {
        var diagTxt = '';
        try {
          var diag = JSON.parse(localStorage.getItem(
            'audiolivros_diag_voz') || 'null');
          if (diag && diag.threads) {
            diagTxt = ' (' + diag.threads + ' threads' +
              (diag.isolado ? '' : ', sem isolamento') + ')';
          }
        } catch (e) {}
        state.erro = nomeVozCatalogo(vozDaFrase) +
          ' está aquecendo neste aparelho; a primeira frase pode demorar um pouco.' +
          diagTxt;
        emit();
      }
      var limiteWatchdog = motorDaFrase === 'online' ? 15000
        : quente
          ? Math.min(40000, Math.max(20000,
              pedacos[indice].length * rtf * 2 + 4000))
          : motorDaFrase === 'kokoro' ? 130000
          : Math.min(40000, Math.max(25000,
              pedacos[indice].length * rtf * 2 + 10000));
      neuralWatchdog = setTimeout(function () {
        if (gen !== generation || !state.tocando) return;
        var outras = vozesCatalogoBaixadas().filter(function (id) {
          return motorKey(id) !== motorDaFrase;
        });
        if (outras.length) {
          /* Não-temporário: temporário de aquecimento é limpo
             pelo expirar ao ver motor quente e voltava p/ a
             promise travada em loop sem som. Declarado até o
             próximo play tentar a escolhida de novo. */
          definirFallback(outras[0], nomeVozCatalogo(vozDaFrase) +
            ' está demorando neste aparelho; segui já com ' +
            nomeVozCatalogo(outras[0]) +
            ' e tento ela de novo no próximo play.');
          generation++;
          speakCurrent();
        } else if (watchdogReinicios < 1) {
          /* Existir voz do navegador NÃO aposenta a escolhida:
             antes esse atalho marcava a Dora como falha e o
             caminho terminava no navegador. Sem outra voz de
             catálogo, reinicia o motor e tenta a escolhida. */
          /* Sem alternativa: a síntese em voo pode estar morta
             segurando a fila serial (troca de voz esperava atrás
             dela). Reinicia o motor e relê a frase na voz
             escolhida, declarado. */
          watchdogReinicios++;
          /* A promise travada fica no neuralCache: sem limpar, o
             retry recebia a MESMA promise morta e travava de novo. */
          Array.from(neuralCache.keys()).forEach(function (k) {
            if (k.indexOf(vozDaFrase + '|') === 0) {
              neuralCache.delete(k); neuralProntos.delete(k);
            }
          });
          resetNeuralMotor(vozDaFrase,
            'O motor da voz foi reiniciado para destravar a troca.');
          state.erro = nomeVozCatalogo(vozDaFrase) +
            ' travou ao preparar; reiniciei o motor e tentei de novo.';
          if (onError) { try { onError(state.erro); } catch (e) {} }
          generation++;
          speakCurrent();
        } else {
          neuralFallback(nomeVozCatalogo(vozDaFrase) +
            ' não respondeu neste aparelho agora.', vozDaFrase, true);
        }
      }, limiteWatchdog);
      var blobAtual = neuralBlob(cap, fra, indice, pedacos[indice],
        vozDaFrase, { prioridade: 2, origem: 'play' });
      /* Futuro enfileira durante a espera, DEPOIS do atual entrar
         na fila serial: prefetch antes bloqueava o som atual. */
      prefetchProximo(indice);
      blobAtual
        .then(function (blob) {
          if (motorDaFrase !== 'online') {
            warmNeuralMotors[motorDaFrase] = true;
          }
          if (gen !== generation || !state.tocando) {
            clearNeuralWatchdog();
            return;
          }
          if (neuralVoiceId() !== vozDaFrase) {
            clearNeuralWatchdog();
            generation++;
            speakCurrent();
            return;
          }
          if (!blob || !blob.size) throw new Error('a voz gerou um áudio vazio');
          tocarBlob(indice, blob, null,
            indice === indiceInicial ? (opcoes.offsetSegundos || 0) : 0,
            indice === indiceInicial ? offsetFracInicial : 0);
        })
        .catch(function (e) {
          if (gen !== generation || !state.tocando) return;
          if (/cancelada/i.test(String((e && e.message) || ''))) return;
          state.gerando = false;
          /* Falha de uma voz não aposenta o motor inteiro: outra
             voz do mesmo catálogo tenta antes do navegador.
             Motivo real vai na mensagem (diagnóstico no print). */
          var detalhe = String((e && e.message) || '').slice(0, 120);
          neuralFallback(nomeVozCatalogo(vozDaFrase) +
            ' não conseguiu narrar neste aparelho agora' +
            (detalhe ? ' (' + detalhe + ').' : '.'),
            vozDaFrase, false);
        });
    }
    if (opcoes.blobRetomada) {
      tocarBlob(indiceInicial, opcoes.blobRetomada, opcoes.urlRetomada,
        opcoes.offsetSegundos || 0, opcoes.offsetFrac || 0);
      return;
    }
    /* Frase inteira em cache (Colab ou pré-gerada a 1×): toca de
       uma vez, em qualquer velocidade via playbackRate. */
    Promise.all([chaveColab(vozDaFrase, text), chaveAudio(vozDaFrase, 1, text)])
      .then(function (chaves) {
        return audioCacheLerChave(AUDIO_CACHE, chaves[0])
          .then(function (colab) {
            return colab && colab.size ? colab
              : audioCacheLerChave(AUDIO_CACHE, chaves[1]);
          });
      })
      .then(function (inteira) {
        if (gen !== generation || !state.tocando) return;
        if (inteira && inteira.size) {
          /* Frase inteira vira um pedaço só: o ponto do seek/skip
             remapeia para fração da frase, não some nem estoura. */
          pedacos = [text];
          if (inicioCharsAlvo > 0) {
            indiceInicial = 0;
            offsetFracInicial = text.length
              ? inicioCharsAlvo / text.length : 0;
          }
        }
        tocarPedaco(indiceInicial);
      }).catch(function () { tocarPedaco(indiceInicial); });
  }
  function neuralFallback(message, failedId, motorFailure) {
    clearNeuralWatchdog();
    if (failedId) {
      failedNeuralVoices[failedId] = true;
      failedAte[failedId] = Date.now() + 120000; // expira: próximo play tenta
    }
    /* Dora/Sofia/Marina são o MESMO motor Kokoro: falhar uma e
       tentar outra alias só repete o cold start em série. Aposenta
       o motor já na primeira falha; outra família assume. */
    if (failedId) falhaExpirada(failedId);
    var mesmoMotorFalhas = failedId ? Object.keys(failedNeuralVoices)
      .filter(function (id) { return motorKey(id) === motorKey(failedId); }).length : 0;
    if (failedId) {
      failedNeuralMotors[motorKey(failedId)] = true;
      failedAte['motor:' + motorKey(failedId)] = Date.now() + 120000;
      warmNeuralMotors[motorKey(failedId)] = false;
    }
    cancelQueuedMotors({ origens: ['prefetch', 'aquecer'] });
    stopNeuralAudio();
    neuralAtual = null;
    pausaRetomavel = null;
    state.gerando = false;
    state.gerandoDesde = 0;
    var baixadas = vozesCatalogoBaixadas();
    if (baixadas.length) {
      definirFallback(baixadas[0], message + ' Continuei com ' +
        nomeVozCatalogo(baixadas[0]) + ', que já está baixada.');
      generation++;
      speakCurrent();
      return;
    }
    limparFallback();
    if (!synth || !findVoice(vozEscolhidaId())) {
      failVoice(message + ' Não há outra voz utilizável aqui; ' +
        'a leitura pausou nesta frase. Baixe outra voz em Vozes e toque em tocar.');
      return;
    }
    var msgBrowser = message + ' Voltei para a voz do navegador.';
    state.erro = msgBrowser;
    fallbackMotivo = msgBrowser;
    if (onError) { try { onError(msgBrowser); } catch (e) {} }
    generation++;
    speakCurrent();
  }

  function limparWebspeechWatchdog() {
    if (webspeechWatchdog) clearTimeout(webspeechWatchdog);
    webspeechWatchdog = null;
  }
  function speakCurrent(opcoes) {
    opcoes = opcoes || {};
    var ch = currentChapter();
    if (!ch || state.frase >= ch.frases.length) {
      advanceChapterOrFinish();
      return;
    }
    var s = settings();
    var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
    var text = '';
    while (state.frase < ch.frases.length) {
      var key = state.capitulo + ':' + state.frase;
      text = prepared.get(key) || normalize(ch.frases[state.frase]);
      if (text && /[A-Za-zÀ-ÿ0-9]/.test(text)) break;
      state.frase++;
    }
    if (state.frase >= ch.frases.length) { advanceChapterOrFinish(); return; }
    /* Expiração do temporário (aqueceu ou estourou o prazo) é
       decidida dentro de prepararFallbackDownload. */
    prepararFallbackDownload();
    var gen = ++generation;
    if (neuralVoiceId()) { speakNeural(text, ch, gen, opcoes); return; }
    if (!synth) { failVoice(noVoiceMessage()); return; }
    var voice = findVoice(vozEscolhidaId());
    if (!voice) { failVoice(noVoiceMessage()); return; }
    /* Retomada/troca de ritmo no meio da frase: relê só do ponto
       estimado em diante (fronteira de palavra), não a frase toda. */
    var inicioChars = Math.max(0, Math.min(text.length - 1,
      Math.floor(opcoes.inicioChars || 0)));
    var textoFalar = text;
    if (inicioChars > 0) {
      var corte = text.indexOf(' ', inicioChars);
      textoFalar = corte >= 0 ? text.slice(corte + 1) : text.slice(inicioChars);
      if (!textoFalar.trim()) textoFalar = text;
    }
    var utterance = new SpeechSynthesisUtterance(textoFalar);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = clamp(velocidadeTotal(), 0.25, 4);
    utterance.pitch = clamp(Number(s.tomVoz) || 1, 0, 2);
    utterance.volume = sleepVolume();
    var startedAt = Date.now();
    var comecou = false;
    webspeechAtual = { inicio: startedAt, texto: text, rate: utterance.rate,
      vozId: voice.voiceURI || voice.name || 'navegador-padrao',
      inicioChars: inicioChars };
    function armarWatchdog() {
      limparWebspeechWatchdog();
      var esperadoMs = textoFalar.length /
        (CHARS_PER_SECOND * utterance.rate) * 1000;
      /* Sem onstart em 6s ou frase estourando 2,5× o esperado:
         a voz do navegador travou (bug conhecido do Chrome).
         Cancela e pausa honesto nesta frase, sem pular o livro. */
      var limite = comecou
        ? Math.max(6000, esperadoMs * 2 + 4000) : 6000;
      webspeechWatchdog = setTimeout(function () {
        if (gen !== generation || !state.tocando) return;
        try { synth.cancel(); } catch (e) {}
        webspeechAtual = null;
        consecutiveErrors++;
        if (consecutiveErrors < 2) {
          state.erro = 'A voz do navegador travou e eu retomei nesta frase.';
          speakCurrent({ inicioChars: inicioChars });
        } else {
          failVoice('A voz do navegador travou nesta frase e a leitura ' +
            'pausou aqui. Toque em tocar de novo ou baixe uma voz do catálogo em Vozes.');
        }
      }, limite);
    }
    utterance.onstart = function () {
      if (gen !== generation) return;
      comecou = true;
      webspeechAtual.inicio = Date.now();
      armarWatchdog();
    };
    utterance.onboundary = function () {
      if (gen !== generation) return;
      comecou = true;
      armarWatchdog();
    };
    utterance.onend = function () {
      if (gen !== generation || !state.tocando) return;
      limparWebspeechWatchdog();
      webspeechAtual = null;
      consecutiveErrors = 0;
      if (Date.now() - startedAt < 300 && textoFalar.length > 40) {
        fastEnds++;
        if (fastEnds >= 3) {
          fastEnds = 0;
          failVoice('A voz não conseguiu narrar neste navegador e a ' +
            'leitura parou para não travar. Toque em tocar de novo ou ' +
            'troque a voz em Vozes.');
          return;
        }
      } else {
        fastEnds = 0;
      }
      state.frase++;
      saveProgressThrottled();
      if (state.frase >= ch.frases.length) advanceChapterOrFinish();
      else { emit(); speakCurrent(); }
    };
    utterance.onerror = function (event) {
      if (gen !== generation || !state.tocando) return;
      if (event.error === 'interrupted' || event.error === 'canceled') return;
      limparWebspeechWatchdog();
      webspeechAtual = null;
      consecutiveErrors++;
      if (consecutiveErrors >= 3) {
        failVoice('A voz falhou várias vezes seguidas e a narração pausou ' +
          'nesta frase. Confira a voz escolhida em Vozes e tente de novo.');
        return;
      }
      /* Erro não pula a frase: tenta a mesma de novo com espera. */
      var genAtError = generation;
      setTimeout(function () {
        if (genAtError !== generation || !state.tocando) return;
        speakCurrent({ inicioChars: inicioChars });
      }, 500);
    };
    state.tocando = true;
    if (!speakingSince) speakingSince = Date.now();
    emit();
    updateMediaSession();
    armarWatchdog();
    synth.speak(utterance);
  }

  function failVoice(message) {
    pauseInternal();
    state.erro = message || 'A voz não conseguiu narrar.';
    saveProgress();
    emit();
    if (onError) { try { onError(state.erro); } catch (e) {} }
  }

  function terminarLivro() {
    state.tocando = false;
    flushListeningSeconds();
    stopKeepAlive();
    saveProgress({ status: 'OUVIDO' });
    emit();
    updateMediaSession();
  }

  function advanceChapterOrFinish() {
    if (resolvendoSecao) return; // pergunta aberta: não avança 2x
    if (state.sonoFimCapitulo) {
      state.sonoFimCapitulo = false;
      // Fica no começo do próximo capítulo que vai ser ouvido,
      // pausado. Seção pulável é pulada com aviso; duvidosa para
      // aqui e a pergunta acontece no próximo play.
      var proximoSono = state.capitulo + 1;
      pauseInternal();
      if (proximoSono < chapters.length) {
        resolvendoSecao = true;
        resolverSecoes(proximoSono, { soPular: true }).then(function (destino) {
          resolvendoSecao = false;
          if (destino >= 0 && destino < chapters.length) {
            state.capitulo = destino;
            state.frase = 0;
            syncChapterState();
            prepareAhead();
          }
          saveProgress();
          emit();
        });
      } else {
        saveProgress();
        emit();
      }
      return;
    }
    if (state.capitulo + 1 < chapters.length) {
      var proximo = state.capitulo + 1;
      // Avanço natural respeita a regra das seções: pula avisando
      // ou pergunta (pausando a narração enquanto pergunta).
      resolvendoSecao = true;
      var tokenAvanco = playToken;
      resolverSecoes(proximo, { token: tokenAvanco }).then(function (destino) {
        resolvendoSecao = false;
        if (destino === -1 && tokenAvanco !== playToken) return; // parou
        if (destino < 0 || destino >= chapters.length) {
          terminarLivro();
          return;
        }
        state.capitulo = destino;
        state.frase = 0;
        syncChapterState();
        prepareAhead();
        saveProgress();
        emit();
        speakCurrent();
      });
      return;
    }
    terminarLivro();
  }

  function pauseInternal(opcoes) {
    opcoes = opcoes || {};
    generation++;
    clearNeuralWatchdog();
    limparWebspeechWatchdog();
    cancelQueuedMotors({ origens: ['prefetch', 'aquecer'] });
    if (opcoes.manterAudio && neuralAtual && neuralAtual.audio &&
        !neuralAtual.audio.paused) {
      /* Pause de verdade com offset: o elemento fica pausado no
         ponto exato e retomar é só play, sem ressintetizar. */
      pausaRetomavel = { cap: neuralAtual.cap, fra: neuralAtual.fra,
        indice: neuralAtual.indice, pedacos: neuralAtual.pedacos,
        texto: neuralAtual.texto, vozId: neuralAtual.vozId,
        blob: neuralAtual.blob, url: neuralAtual.url,
        offsetSegundos: neuralAtual.audio.currentTime || 0,
        offsetFrac: neuralAtual.offsetFrac || 0,
        offsetChars: offsetAtualChars() };
      inicioPendente = null; // a pausa retomável já carrega o ponto
      try { neuralAtual.audio.pause(); } catch (e) {}
      neuralAtual = null;
    } else {
      if (!opcoes.manterPausa) pausaRetomavel = null;
      /* Voz do navegador não tem áudio retomável: o ponto estimado
         vira inicioPendente e o próximo play relê dali, não do
         começo da frase. Pause gerando (sem áudio ainda) mantém o
         pendente do seek/skip; sem manterAudio (stop/erro) limpa. */
      if (opcoes.manterAudio && webspeechAtual && state.tocando) {
        registrarInicioPendente(offsetAtualChars());
      } else if (!opcoes.manterAudio && !opcoes.manterPausa) {
        inicioPendente = null;
      }
      stopNeuralAudio();
      neuralAtual = null;
    }
    webspeechAtual = null;
    state.gerando = false;
    state.gerandoDesde = 0;
    if (synth) synth.cancel();
    state.tocando = false;
    if (neuralAudio) neuralAudio.volume = 1;
    flushListeningSeconds();
    stopKeepAlive();
    updateMediaSession();
  }

  function restartIfPlaying(opcoes) {
    unlockNeuralAudio();
    cancelQueuedMotors({ origens: ['prefetch', 'aquecer'] });
    pausaRetomavel = null;
    /* O ponto do seek/skip fica registrado mesmo pausado: antes ele
       era descartado aqui e o play relia a frase do começo. Tocando,
       o pendente cobre a janela gerando até o áudio assumir. */
    registrarInicioPendente(opcoes && opcoes.inicioChars);
    if (!state.tocando) { emit(); return; }
    generation++;
    stopNeuralAudio();
    neuralAtual = null;
    /* Cache em memória NÃO é limpo: aquecimento/pré-busca já feitos
       continuam valendo (era o aquecimento desperdiçado no play). */
    if (synth) synth.cancel();
    speakCurrent(opcoes);
  }

  function startSleepTicker() {
    if (sleepInterval) clearInterval(sleepInterval);
    sleepInterval = setInterval(function () {
      if (!sleepDeadline) {
        clearInterval(sleepInterval);
        sleepInterval = null;
        return;
      }
      state.sonoRestanteMs = Math.max(0, sleepDeadline - Date.now());
      if (neuralAudio && state.tocando) neuralAudio.volume = sleepVolume();
      atualizarPosicaoMedia();
      if (state.sonoRestanteMs <= 0) {
        sleepDeadline = null;
        state.sonoRestanteMs = null;
        clearInterval(sleepInterval);
        sleepInterval = null;
        Player.pause();
      }
      emit();
    }, 1000);
  }

  function aquecerInterno(livro, vozId, seq) {
    function preGerarComeco(lista) {
      if (seq !== aquecimentoSeq || state.tocando || !lista || !lista.length) {
        return true;
      }
      var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
      var cap = clamp(livro.capituloAtual || 0, 0, lista.length - 1);
      var fra = Math.max(0, livro.fraseAtual || 0);
      var tarefas = [];
      var chars = 0;
      var limiteTarefas = isOnlineRapida(vozId) ? 6 : 24;
      var limiteChars = isOnlineRapida(vozId) ? 4000 : 3600;
      while (cap < lista.length && tarefas.length < limiteTarefas &&
             chars < limiteChars) {
        var frases = lista[cap].frases || [];
        while (fra < frases.length && tarefas.length < limiteTarefas &&
               chars < limiteChars) {
          var texto = normalize(frases[fra]);
          if (texto && /[A-Za-zÀ-ÿ0-9]/.test(texto)) {
            var pedacos = splitNeuralText(texto, vozId);
            for (var i = 0; i < pedacos.length &&
                 tarefas.length < limiteTarefas && chars < limiteChars; i++) {
              tarefas.push({ cap: cap, fra: fra, pedaco: i, texto: pedacos[i] });
              chars += pedacos[i].length;
            }
          }
          fra++;
        }
        cap++; fra = 0;
      }
      /* Serial mesmo online: aquecimento é fundo, não rajada.
         Para quando a narração começa (prioridade do play fura a
         fila e o passo seguinte confere state.tocando). */
      var indice = 0;
      function passo() {
        if (seq !== aquecimentoSeq || state.tocando ||
            indice >= tarefas.length) return true;
        var t = tarefas[indice++];
        return neuralBlob(t.cap, t.fra, t.pedaco, t.texto, vozId,
          { prioridade: 0, origem: 'aquecer' })
          .then(passo, passo);
      }
      return passo();
    }
    if (isOnlineRapida(vozId)) {
      if (!livro || !A.DB) return Promise.resolve(true);
      return A.DB.getChapters(livro.id).then(preGerarComeco)
        .catch(function () { return false; });
    }
    var motor = A.KokoroVoices && A.KokoroVoices.isKokoro(vozId)
      ? A.KokoroVoices : A.PiperVoices;
    if (!motor || !motor.ensureVoice) return Promise.resolve(false);
    return motor.ensureVoice(vozId).then(function () {
      warmNeuralMotors[motorKey(vozId)] = true;
      if (!livro || !A.DB || seq !== aquecimentoSeq || state.tocando) {
        return true;
      }
      return A.DB.getChapters(livro.id).then(preGerarComeco);
    }).catch(function () { return false; });
  }

  /* ================================================================== *
   * Preparação visível (pré-geração com loading de verdade)
   *
   * Samuel pediu: tocar em preparar, ver o processo rodando com
   * progresso real e depois ouvir tudo sem espera. Um job por vez,
   * capítulo / livro / janela de ~4 min separados, com:
   *  - progresso real por trecho (pedaço), frase e caractere;
   *  - ETA pelo ritmo medido neste aparelho (EMA do tempo entre
   *    trechos concluídos; acerto de cache entra no ritmo, porque
   *    é assim que a barra anda de verdade);
   *  - pausar/continuar/cancelar sem quebrar a fila do play
   *    (prioridade 0: o trecho tocando, prioridade 2, sempre fura);
   *  - ouvir parcial: com 30s prontos já dá para ouvir e a janela
   *    continua preparando em fundo;
   *  - checkpoint persistido: reload no meio retoma sozinho e a
   *    conferência de cache pula o que já ficou guardado;
   *  - voz escolhida de verdade (Dora/Sofia/Marina e catálogo):
   *    voz do navegador nunca entra no lote e falha neural nunca
   *    vira voz do sistema sem a pessoa escolher;
   *  - espaço estimado antes (WAV/PCM) com a conta do Opus ao lado
   *    e poda LRU protegendo atual/marcado (ver índice acima).
   * ================================================================== */
  var PRE_KEY = 'audiolivros_pregeracao_v1';
  var PRE_JANELA_CHARS = 4 * 60 * CHARS_PER_SECOND; // ~4 min de narração
  var PRE_LIBERA_SEGUNDOS = 30; // ouvir parcial com 30s prontos
  function bytesPorCharPre(vozId) {
    /* WAV PCM 24 kHz mono 16 bits = 48 KB/s de áudio; a ~14
       caracteres/s de narração, ≈3.430 B/char. MP3 online ≈430.
       Opus a 32 kbps seria ≈286 B/char (~12× menos), mas codificar
       em lote no navegador (WebCodecs + mux WebM/Ogg) ainda não é
       confiável em todo aparelho e o <audio> de alguns navegadores
       não toca Opus: fica a conta visível, o formato segue WAV. */
    if (isOnlineRapida(vozId)) return 430;
    return opusSuporte ? 286 : 3430;
  }
  function bytesPorCharOpus(vozId) {
    return isOnlineRapida(vozId) ? 430 : 286;
  }
  function formatoPre(vozId) {
    if (isOnlineRapida(vozId)) return 'MP3';
    return opusSuporte ? 'Opus' : 'WAV';
  }
  function vozCatalogoPre(id) {
    return isOnlineRapida(id) ||
      !!(A.KokoroVoices && A.KokoroVoices.isKokoro(id)) ||
      !!(A.PiperVoices && A.PiperVoices.isNeural(id));
  }
  function motivoVozPre(id) {
    if (!vozCatalogoPre(id)) {
      return 'A voz do navegador não entra na preparação em lote. ' +
        'Escolha Dora, Sofia, Marina ou outra voz do catálogo em Vozes.';
    }
    if (isOnlineRapida(id) && !onlineRapidoPermitido()) {
      return 'Ligue o processamento rápido online em Vozes antes de preparar.';
    }
    if (!vozCatalogoBaixada(id)) {
      return 'Baixe ' + nomeVozCatalogo(id) +
        ' em Vozes antes de preparar o áudio.';
    }
    return '';
  }
  /* Voz do lote é a ESCOLHIDA (ou a do checkpoint retomado), nunca
     fallback temporário nem navegador: preparar com outra voz
     encheria o cache de áudio que a pessoa não pediu. */
  function resolverVozPre(explicita) {
    var id = explicita || vozEscolhidaId();
    var motivo = motivoVozPre(id);
    if (motivo) throw new Error(motivo);
    return id;
  }
  function montarTarefasPre(livro, escopo, capituloAlvo, fraseInicio, vozId) {
    if (!livro || livro.id == null || !A.DB) {
      return Promise.reject(new Error('Livro indisponível para preparar.'));
    }
    return A.DB.getChapters(livro.id).then(function (lista) {
      lista = lista || [];
      var normalize = A.Text ? A.Text.normalizeForSpeech
        : function (t) { return t; };
      var tarefas = [];
      var frasesVistas = {};
      function empurrar(cap, titulo, fra, frase) {
        var texto = normalize(frase);
        if (!texto || !/[A-Za-zÀ-ÿ0-9]/.test(texto)) return 0;
        var chars = 0;
        splitNeuralText(texto, vozId).forEach(function (pedaco, q) {
          tarefas.push({ cap: cap, capTitulo: titulo || '', fra: fra,
            pedaco: q, texto: pedaco, jaGuardado: false });
          chars += pedaco.length;
        });
        if (chars) frasesVistas[cap + ':' + fra] = true;
        return chars;
      }
      if (escopo === 'janela') {
        var cap0 = clamp(capituloAlvo || 0, 0, Math.max(0, lista.length - 1));
        var fra0 = Math.max(0, fraseInicio || 0);
        var acumulado = 0;
        for (var c = cap0; c < lista.length && acumulado < PRE_JANELA_CHARS; c++) {
          var frasesJ = lista[c].frases || [];
          for (var f = c === cap0 ? fra0 : 0;
               f < frasesJ.length && acumulado < PRE_JANELA_CHARS; f++) {
            acumulado += empurrar(c, lista[c].titulo, f, frasesJ[f]);
          }
        }
      } else {
        lista.forEach(function (capitulo, i) {
          if (escopo === 'capitulo' && i !== capituloAlvo) return;
          (capitulo.frases || []).forEach(function (frase, f) {
            empurrar(i, capitulo.titulo, f, frase);
          });
        });
      }
      tarefas.forEach(function (t, i) { t.indice = i; });
      var totalChars = tarefas.reduce(function (x, t) {
        return x + t.texto.length;
      }, 0);
      return { tarefas: tarefas, totalChars: totalChars,
        totalFrases: Object.keys(frasesVistas).length,
        totalCapitulos: lista.length };
    });
  }
  /* Chaves completas já guardadas (todas as variantes que o play
     aceita: Colab, velocidade assada, 1× e legado v1). Conferir
     pelo conjunto de URLs do cache, sem ler blob nenhum. */
  function chavesGuardadasPre() {
    if (!self.caches) return Promise.resolve(new Set());
    return Promise.all([reconciliarCacheAudio(AUDIO_CACHE),
      reconciliarCacheAudio(AUDIO_CACHE_LEGADO)]).then(function (partes) {
      var conjunto = new Set();
      partes.forEach(function (info, idx) {
        var prefixo = idx === 0 ? 'v2|' : 'v1|';
        info.urls.forEach(function (u) {
          var marca = '/__audio/';
          var pos = u.indexOf(marca);
          if (pos < 0) return;
          try {
            conjunto.add(prefixo +
              decodeURIComponent(u.slice(pos + marca.length)));
          } catch (e) {}
        });
      });
      return conjunto;
    }).catch(function () { return new Set(); });
  }
  function tarefaGuardadaPre(tarefa, vozId, assada, conjunto) {
    return Promise.all([
      chaveColab(vozId, tarefa.texto),
      chaveAudio(vozId, assada, tarefa.texto),
      assada !== 1 ? chaveAudio(vozId, 1, tarefa.texto)
        : Promise.resolve('')
    ]).then(function (chaves) {
      /* Devolve ONDE achou: quem confere adota o metadado
         (livro/capítulo/marcado) e o LRU protege o escopo. */
      for (var i = 0; i < chaves.length; i++) {
        if (chaves[i] && conjunto.has('v2|' + chaves[i])) {
          return { cacheNome: AUDIO_CACHE, chave: chaves[i] };
        }
      }
      var legado = hashTexto(vozId + '|' + assada.toFixed(2) + '|' +
        tarefa.texto);
      var legadoUm = hashTexto(vozId + '|1.00|' + tarefa.texto);
      if (conjunto.has('v1|' + legado)) {
        return { cacheNome: AUDIO_CACHE_LEGADO, chave: legado };
      }
      if (conjunto.has('v1|' + legadoUm)) {
        return { cacheNome: AUDIO_CACHE_LEGADO, chave: legadoUm };
      }
      return null;
    });
  }
  function conferirGuardadasPre(tarefas, vozId, assada, aoAndar, adotar) {
    return chavesGuardadasPre().then(function (conjunto) {
      var indice = 0;
      function lote() {
        var fatia = tarefas.slice(indice, indice + 40);
        if (!fatia.length) return Promise.resolve(tarefas);
        indice += fatia.length;
        return Promise.all(fatia.map(function (t) {
          return tarefaGuardadaPre(t, vozId, assada, conjunto)
            .then(function (achado) {
              t.jaGuardado = !!achado;
              if (achado && adotar) {
                return adotarMetaCache(achado.cacheNome, achado.chave,
                  adotar(t));
              }
            });
        })).then(function () {
          if (aoAndar && aoAndar(indice, tarefas.length) === false) {
            return tarefas; // cancelado/pausado no meio: para aqui
          }
          return lote();
        });
      }
      return lote();
    });
  }
  function resumoTarefasPre(montado, vozId) {
    var guardados = montado.tarefas.filter(function (t) {
      return t.jaGuardado;
    });
    var charsGuardados = guardados.reduce(function (x, t) {
      return x + t.texto.length;
    }, 0);
    var charsNovos = montado.totalChars - charsGuardados;
    return {
      totalPedacos: montado.tarefas.length,
      totalFrases: montado.totalFrases,
      totalChars: montado.totalChars,
      jaGuardadosPedacos: guardados.length,
      faltamPedacos: montado.tarefas.length - guardados.length,
      bytesEstimados: montado.totalChars * bytesPorCharPre(vozId),
      bytesNovosEstimados: charsNovos * bytesPorCharPre(vozId),
      bytesEstimadosOpus: montado.totalChars * bytesPorCharOpus(vozId)
    };
  }
  /* Estimativa honesta antes de começar: trechos/frases, quanto já
     está guardado (pula), espaço novo estimado e se cabe no teto
     do cache sem apagar o protegido. Voz fora do lote não bloqueia
     a conta: volta pronta=false com o motivo. */
  function estimarPreGeracao(livro, escopo, opcoes) {
    opcoes = opcoes || {};
    escopo = escopo === 'livro' || escopo === 'janela' ? escopo : 'capitulo';
    var capituloAlvo = typeof opcoes.capitulo === 'number' ? opcoes.capitulo
      : livro && typeof livro.capituloAtual === 'number'
        ? livro.capituloAtual : state.capitulo || 0;
    var fraseInicio = typeof opcoes.frase === 'number' ? opcoes.frase
      : livro && typeof livro.fraseAtual === 'number'
        ? livro.fraseAtual : state.frase || 0;
    var vozId = opcoes.vozId || vozEscolhidaId();
    var motivo = motivoVozPre(vozId);
    var vozParaConta = vozCatalogoPre(vozId) ? vozId : 'kokoro:dora';
    var chaveCache = [livro && livro.id, escopo, capituloAlvo, fraseInicio,
      vozId, velocidadeAssada().toFixed(2)].join('|');
    if (!opcoes.forcar && preEstimativaCache &&
        preEstimativaCache.chave === chaveCache &&
        Date.now() - preEstimativaCache.em < 60000) {
      return Promise.resolve(preEstimativaCache.valor);
    }
    return sondarOpus().then(function () {
    return montarTarefasPre(livro, escopo, capituloAlvo, fraseInicio,
      vozParaConta); }).then(function (montado) {
      return conferirGuardadasPre(montado.tarefas, vozParaConta,
        velocidadeAssada(), null, function (t) {
          return { livroId: livro && livro.id, capitulo: t.cap };
        }).then(function () {
        return Player.espacoAudioCache().then(function (espaco) {
          var resumo = resumoTarefasPre(montado, vozParaConta);
          var valor = Object.assign({
            escopo: escopo, capitulo: capituloAlvo, frase: fraseInicio,
            livroId: livro && livro.id, titulo: (livro && livro.titulo) || '',
            vozId: vozId,
            vozNome: vozCatalogoPre(vozId) ? nomeVozCatalogo(vozId)
              : 'Voz do navegador',
            pronta: !motivo, motivo: motivo,
            online: isOnlineRapida(vozId),
            espacoBytes: espaco.bytes, espacoItens: espaco.itens,
            tetoBytes: espaco.tetoBytes,
            protegidosBytes: espaco.protegidosBytes || 0,
            /* Cabe se couber direto OU podando o não-protegido
               (LRU): cache cheio de áudio velho não bloqueia. */
            cabe: resumo.bytesEstimados <= espaco.tetoBytes &&
              (espaco.bytes + resumo.bytesNovosEstimados <=
                espaco.tetoBytes ||
               (espaco.protegidosBytes || 0) +
                 resumo.bytesNovosEstimados <= espaco.tetoBytes),
            /* Não caber inteiro NÃO desabilita: prepara em partes
               retomáveis (capítulos prontos primeiro, ouve parcial,
               continua quando liberar espaço). */
            cabeEmPartes: true,
            formato: formatoPre(vozParaConta),
            quotaBytes: espaco.quotaBytes || 0,
            persistente: !!espaco.persistente,
            avisoTermico: !isOnlineRapida(vozId) && escopo === 'livro'
              ? 'Gerar o livro inteiro no aparelho esquenta e gasta ' +
                'bateria: melhor na tomada, ou prepare capítulo/janela.'
              : ''
          }, resumo);
          preEstimativaCache = { chave: chaveCache, em: Date.now(),
            valor: valor };
          return valor;
        });
      });
    });
  }
  function tempoAtivoPre(job) {
    return job.tempoAtivoMs +
      (job.ativoDesde ? Date.now() - job.ativoDesde : 0);
  }
  function snapshotPre(job) {
    if (!job) return null;
    var totalChars = job.totalChars || 0;
    var feitosChars = Math.min(job.feitosChars || 0, totalChars);
    var restantesChars = Math.max(0, totalChars - feitosChars);
    var eta = null;
    if (job.status === 'pronto') eta = 0;
    else if (job.emaMsPorChar > 0 && job.feitosPedacos >= 2 &&
             restantesChars > 0) {
      eta = Math.round(restantesChars * job.emaMsPorChar / 1000);
    }
    /* Parcial pronto é CONTÍGUO do início do escopo: trecho
       guardado no meio do capítulo não libera ouvir daqui. */
    var segundosProntos = Math.floor(
      (job.contiguoChars || 0) / CHARS_PER_SECOND);
    return {
      id: job.id, livroId: job.livroId, titulo: job.titulo || '',
      escopo: job.escopo, capitulo: job.capitulo, frase: job.frase || 0,
      capituloTitulo: job.atual ? job.atual.capTitulo || '' : '',
      vozId: job.vozId, vozNome: job.vozNome, online: !!job.online,
      assada: typeof job.assada === 'number' ? job.assada : null,
      status: job.status, fase: job.fase || '',
      percentual: totalChars
        ? Math.min(100, Math.floor(feitosChars / totalChars * 100))
        : job.status === 'pronto' ? 100 : 0,
      feitosPedacos: job.feitosPedacos || 0,
      totalPedacos: job.totalPedacos || 0,
      feitosFrases: job.feitosFrases || 0,
      totalFrases: job.totalFrases || 0,
      feitosChars: feitosChars, totalChars: totalChars,
      cacheHits: job.cacheHits || 0, gerados: job.gerados || 0,
      jaGuardadosPedacos: job.jaGuardadosPedacos || 0,
      atual: job.atual ? { capitulo: job.atual.cap,
        capituloTitulo: job.atual.capTitulo || '', frase: job.atual.fra,
        pedaco: job.atual.pedaco } : null,
      emVoo: job.emVoo || 0,
      etaSegundos: eta,
      ritmoCharsPorSegundo: job.emaMsPorChar > 0
        ? Math.round(1000 / job.emaMsPorChar * 10) / 10 : null,
      decorridoSegundos: Math.round(tempoAtivoPre(job) / 1000),
      segundosProntos: segundosProntos,
      prontoParcial: job.status === 'pronto' ||
        segundosProntos >= PRE_LIBERA_SEGUNDOS,
      bytesEstimados: job.bytesEstimados || 0,
      bytesNovosEstimados: job.bytesNovosEstimados || 0,
      bytesEstimadosOpus: job.bytesEstimadosOpus || 0,
      bytesGerados: job.bytesGerados || 0,
      espacoBytes: job.espacoBytes || 0,
      tetoBytes: job.tetoBytes || CACHE_MAX_BYTES,
      marcado: !!job.marcado,
      emPartes: !!job.emPartes,
      formato: job.formato || formatoPre(job.vozId),
      erro: job.erro ? String(job.erro.message || job.erro) : '',
      iniciadoEm: job.iniciadoEm || 0,
      atualizadoEm: job.atualizadoEm || 0,
      concluidoEm: job.concluidoEm || 0,
      retomavel: job.status === 'pausado' ||
        job.status === 'interrompido' || job.status === 'cancelado' ||
        job.status === 'erro'
    };
  }
  function persistirPre(job, forcar) {
    if (!job) return;
    var agora = Date.now();
    if (!forcar && agora - (job.persistidoEm || 0) < 1000) return;
    job.persistidoEm = agora;
    job.atualizadoEm = agora;
    var snap = snapshotPre(job);
    /* Checkpoint: o que basta para retomar após reload. O status
       salvo de um job rodando é 'gerando': se a página morrer, na
       volta ele vira 'interrompido' e retoma conferindo o cache. */
    var salvo = Object.assign({}, snap, {
      status: job.status === 'conferindo' || job.status === 'preparando'
        ? 'gerando' : job.status === 'cancelando' ? 'cancelado'
        : job.status,
      tempoAtivoMs: tempoAtivoPre(job)
    });
    prePersistida = salvo;
    try { localStorage.setItem(PRE_KEY, JSON.stringify(salvo)); }
    catch (e) {}
  }
  function carregarPrePersistida() {
    if (prePersistida) return prePersistida;
    try {
      var bruto = localStorage.getItem(PRE_KEY);
      if (!bruto) return null;
      var dados = JSON.parse(bruto);
      if (!dados || dados.livroId == null || !dados.escopo) return null;
      if (dados.status === 'gerando') dados.status = 'interrompido';
      prePersistida = dados;
      return dados;
    } catch (e) { return null; }
  }
  function snapshotPreAtual() {
    if (preJob) return snapshotPre(preJob);
    var salvo = carregarPrePersistida();
    return salvo ? Object.assign({}, salvo, {
      retomavel: salvo.status === 'pausado' ||
        salvo.status === 'interrompido' || salvo.status === 'cancelado' ||
        salvo.status === 'erro',
      prontoParcial: salvo.status === 'pronto' ||
        (salvo.segundosProntos || 0) >= PRE_LIBERA_SEGUNDOS
    }) : null;
  }
  function emitirPre(job, forcar) {
    var agora = Date.now();
    if (!forcar && agora - (job.emitidoEm || 0) < 250) return;
    job.emitidoEm = agora;
    job.atualizadoEm = agora;
    var snap = snapshotPre(job);
    state.preGeracao = snap;
    (job.ouvintes || []).forEach(function (fn) {
      try { fn(snap.feitosChars, snap.totalChars, snap); } catch (e) {}
    });
    emit();
  }
  function ligarTickerPre(job) {
    if (preTicker) clearInterval(preTicker);
    preTicker = setInterval(function () {
      if (preJob !== job || job.status === 'pausado' ||
          job.status === 'pronto' || job.status === 'cancelado' ||
          job.status === 'erro') {
        clearInterval(preTicker);
        preTicker = null;
        return;
      }
      emitirPre(job, true);
      persistirPre(job, false);
    }, 1000);
  }
  function contabilizarPre(job, tarefa, cacheHit, bytes) {
    job.feitosPedacos++;
    job.feitosChars += tarefa.texto.length;
    if (cacheHit) job.cacheHits++;
    else { job.gerados++; job.bytesGerados += bytes || 0; }
    var chaveFrase = tarefa.cap + ':' + tarefa.fra;
    if (job.frasesRestantes[chaveFrase] != null) {
      job.frasesRestantes[chaveFrase]--;
      if (job.frasesRestantes[chaveFrase] <= 0) job.feitosFrases++;
    }
    if (typeof tarefa.indice === 'number' && job.feitosIndices) {
      job.feitosIndices.add(tarefa.indice);
      while (job.feitosIndices.has(job.contiguoIndice || 0)) {
        var tCont = job.tarefas[job.contiguoIndice || 0];
        job.contiguoChars = (job.contiguoChars || 0) +
          (tCont ? tCont.texto.length : 0);
        job.contiguoIndice = (job.contiguoIndice || 0) + 1;
      }
    }
    /* Ritmo medido SÓ da síntese: tempo ativo entre trechos
       gerados por caractere, média móvel. Acerto de cache não
       entra (anda instantâneo e faria o ETA prometer 0s para o
       que ainda falta sintetizar); o primeiro trecho gerado
       (aquecimento do motor + conferência) também não entra. */
    if (!cacheHit) {
      var ativo = tempoAtivoPre(job);
      if (job.ultimoFeitoAtivoEm != null && tarefa.texto.length > 0) {
        var dt = Math.max(1, ativo - job.ultimoFeitoAtivoEm);
        var amostra = dt / tarefa.texto.length;
        if (amostra > 0 && amostra < 1000) {
          job.emaMsPorChar = job.emaMsPorChar > 0
            ? job.emaMsPorChar * 0.6 + amostra * 0.4 : amostra;
        }
      }
      job.ultimoFeitoAtivoEm = ativo;
    }
    persistirPre(job, false);
    emitirPre(job, false);
  }
  function esperarSePausadoPre(job) {
    if (!job.pausado || job.cancelado || job.erro) {
      return Promise.resolve();
    }
    if (!job.espera) {
      job.espera = new Promise(function (resolve) {
        job.liberarEspera = resolve;
      });
    }
    return job.espera.then(function () {
      job.espera = null;
      job.liberarEspera = null;
    });
  }
  function liberarEsperaPre(job) {
    if (job.liberarEspera) job.liberarEspera();
  }
  function executarPre(job) {
    return sondarOpus().then(function () {
    job.formato = formatoPre(job.vozId);
    job.fase = 'conferindo';
    job.status = job.pausado ? 'pausado' : 'conferindo';
    emitirPre(job, true);
    return montarTarefasPre(job.livro, job.escopo, job.capitulo,
      job.frase, job.vozId).then(function (montado) {
      job.tarefas = montado.tarefas;
      job.totalChars = montado.totalChars;
      job.totalFrases = montado.totalFrases;
      job.totalPedacos = montado.tarefas.length;
      job.frasesRestantes = {};
      montado.tarefas.forEach(function (t) {
        var k = t.cap + ':' + t.fra;
        job.frasesRestantes[k] = (job.frasesRestantes[k] || 0) + 1;
      });
      if (!montado.tarefas.length) {
        throw new Error('Não há texto para preparar neste escopo.');
      }
      emitirPre(job, true);
      persistirPre(job, true);
      /* Conferência em lotes: o que já está guardado conta como
         feito na hora (cache skip visível) e não sintetiza de novo. */
      var conferidas = 0;
      var conjuntoGuardadas = null;
      function conferirLote() {
        if (job.cancelado || job.erro) return Promise.resolve();
        return esperarSePausadoPre(job).then(function () {
          if (job.cancelado || job.erro) return null;
          var fatia = job.tarefas.slice(conferidas, conferidas + 40);
          if (!fatia.length) return null;
          conferidas += fatia.length;
          var carregarConjunto = conjuntoGuardadas
            ? Promise.resolve(conjuntoGuardadas)
            : chavesGuardadasPre().then(function (conjunto) {
                conjuntoGuardadas = conjunto;
                return conjunto;
              });
          return carregarConjunto.then(function (conjunto) {
            return Promise.all(fatia.map(function (t) {
              return tarefaGuardadaPre(t, job.vozId, job.assada, conjunto)
                .then(function (achado) {
                  t.jaGuardado = !!achado;
                  if (achado) {
                    return adotarMetaCache(achado.cacheNome,
                      achado.chave, { livroId: job.livroId,
                        capitulo: t.cap, marcado: job.marcado });
                  }
                });
            }));
          }).then(function () {
            fatia.forEach(function (t) {
              if (t.jaGuardado) {
                job.jaGuardadosPedacos++;
                contabilizarPre(job, t, true, 0);
              }
            });
            emitirPre(job, false);
            return conferirLote();
          });
        });
      }
      return conferirLote();
    }).then(function () {
      if (job.cancelado || job.erro) return null;
      var resumo = resumoTarefasPre({ tarefas: job.tarefas,
        totalChars: job.totalChars, totalFrases: job.totalFrases },
        job.vozId);
      job.bytesEstimados = resumo.bytesEstimados;
      job.bytesNovosEstimados = resumo.bytesNovosEstimados;
      job.bytesEstimadosOpus = resumo.bytesEstimadosOpus;
      return Player.espacoAudioCache().then(function (espaco) {
        job.espacoBytes = espaco.bytes;
        job.tetoBytes = espaco.tetoBytes;
        job.emPartes = job.bytesEstimados > espaco.tetoBytes ||
          (espaco.protegidosBytes || 0) + job.bytesNovosEstimados >
            espaco.tetoBytes;
        job.formato = formatoPre(job.vozId);
        job.fase = 'gerando';
        job.status = job.pausado ? 'pausado' : 'gerando';
        emitirPre(job, true);
        persistirPre(job, true);
        var faltantes = job.tarefas.filter(function (t) {
          return !t.jaGuardado;
        });
        var indice = 0;
        var textosVistos = {};
        var vias = isOnlineRapida(job.vozId) ? 3 : 1;
        function via() {
          if (job.cancelado || job.erro || indice >= faltantes.length) {
            return Promise.resolve();
          }
          return esperarSePausadoPre(job).then(function () {
            if (job.cancelado || job.erro ||
                indice >= faltantes.length) return null;
            var t = faltantes[indice++];
            job.atual = t;
            job.emVoo++;
            emitirPre(job, false);
            var duplicado = !!textosVistos[t.texto];
            textosVistos[t.texto] = true;
            return neuralBlob(t.cap, t.fra, t.pedaco, t.texto, job.vozId,
              { prioridade: 0, origem: 'pregerar', livroId: job.livroId,
                marcado: job.marcado, assada: job.assada })
              .then(function (blob) {
                job.emVoo--;
                if (blob && blob.__cacheOk === false) {
                  job.falhasCache++;
                  throw new Error('Espaço do aparelho cheio por agora: ' +
                    'o que já ficou pronto dá para ouvir offline e ' +
                    'continuar depois retoma daqui (preparo em partes).');
                }
                contabilizarPre(job, t,
                  duplicado || !!(blob && blob.__cacheHit),
                  duplicado ? 0 : blob && blob.size);
                return via();
              }).catch(function (e) {
                job.emVoo = Math.max(0, job.emVoo - 1);
                if (job.cancelado &&
                    /cancelada/i.test(String((e && e.message) || ''))) {
                  return null;
                }
                if (!job.erro) {
                  job.erro = e;
                  /* Falhou: não seguir gerando o resto em fundo
                     (outras vias online enfileiradas/em voo). */
                  cancelQueuedMotors({ origens: ['pregerar'] });
                }
                return null;
              });
          });
        }
        var todas = [];
        for (var v = 0; v < vias; v++) todas.push(via());
        return Promise.all(todas);
      });
    }).catch(function (e) {
      if (!job.erro && !job.cancelado) job.erro = e;
      return null;
    }).then(function () {
      job.atual = null;
      job.emVoo = 0;
      if (job.ativoDesde) {
        job.tempoAtivoMs += Date.now() - job.ativoDesde;
        job.ativoDesde = null;
      }
      if (job.cancelado) {
        job.status = 'cancelado';
      } else if (job.erro) {
        job.status = 'erro';
      } else {
        job.status = 'pronto';
        job.concluidoEm = Date.now();
        job.feitosChars = job.totalChars;
        job.contiguoChars = job.totalChars;
      }
      preGeracaoCancelada = job.status === 'cancelado';
      persistirPre(job, true);
      emitirPre(job, true);
      preEstimativaCache = null;
      var snap = snapshotPre(job);
      var resultado = Object.assign({}, snap, {
        cancelado: job.status === 'cancelado',
        feitos: snap.feitosChars, total: snap.totalChars,
        pedacos: snap.totalPedacos, falhasCache: job.falhasCache || 0
      });
      if (job.status === 'erro') throw job.erro;
      return resultado;
    });
    });
  }
  function iniciarPre(livro, escopo, onProgress, opcoes) {
    opcoes = opcoes || {};
    escopo = escopo === 'livro' || escopo === 'janela' ? escopo : 'capitulo';
    if (preJob && (preJob.status === 'gerando' ||
        preJob.status === 'conferindo' || preJob.status === 'preparando' ||
        preJob.status === 'pausado' || preJob.status === 'cancelando')) {
      /* Um job por vez, sem quebrar a fila: quem pede de novo só
         acompanha o que já está rodando. */
      if (onProgress) preJob.ouvintes.push(onProgress);
      emitirPre(preJob, true);
      return preJob.promise;
    }
    var vozId;
    try { vozId = resolverVozPre(opcoes.vozId); }
    catch (e) { return Promise.reject(e); }
    if (!livro || livro.id == null) {
      return Promise.reject(new Error('Livro indisponível para preparar.'));
    }
    var capituloAlvo = typeof opcoes.capitulo === 'number' ? opcoes.capitulo
      : typeof livro.capituloAtual === 'number' ? livro.capituloAtual
      : state.bookId != null && String(state.bookId) === String(livro.id)
        ? state.capitulo || 0 : 0;
    var fraseInicio = typeof opcoes.frase === 'number' ? opcoes.frase
      : typeof livro.fraseAtual === 'number' ? livro.fraseAtual : 0;
    var job = {
      id: 'pre-' + Date.now().toString(36),
      livro: livro, livroId: livro.id, titulo: livro.titulo || '',
      escopo: escopo, capitulo: capituloAlvo, frase: fraseInicio,
      vozId: vozId, vozNome: nomeVozCatalogo(vozId),
      online: isOnlineRapida(vozId),
      assada: typeof opcoes.assada === 'number'
        ? opcoes.assada : velocidadeAssada(),
      status: 'preparando', fase: 'preparando',
      pausado: false, cancelado: false, erro: null,
      tarefas: [], frasesRestantes: {},
      totalPedacos: 0, totalFrases: 0, totalChars: 0,
      feitosPedacos: 0, feitosFrases: 0, feitosChars: 0,
      cacheHits: 0, gerados: 0, jaGuardadosPedacos: 0,
      bytesEstimados: 0, bytesNovosEstimados: 0, bytesEstimadosOpus: 0,
      bytesGerados: 0, espacoBytes: 0, tetoBytes: CACHE_MAX_BYTES,
      marcado: !!opcoes.marcado,
      atual: null, emVoo: 0, falhasCache: 0,
      feitosIndices: new Set(), contiguoIndice: 0, contiguoChars: 0,
      emaMsPorChar: 0, ultimoFeitoAtivoEm: null,
      tempoAtivoMs: 0, ativoDesde: Date.now(),
      iniciadoEm: Date.now(), atualizadoEm: Date.now(), concluidoEm: 0,
      ouvintes: onProgress ? [onProgress] : [],
      espera: null, liberarEspera: null, promise: null
    };
    preJob = job;
    preGeracaoCancelada = false;
    persistirPre(job, true);
    emitirPre(job, true);
    ligarTickerPre(job);
    job.promise = executarPre(job);
    /* Quem só acompanha pela tela não pode gerar rejeição órfã. */
    job.promise.catch(function () {});
    return job.promise;
  }
  function pausarPre() {
    var job = preJob;
    if (!job || job.pausado || job.cancelado ||
        (job.status !== 'gerando' && job.status !== 'conferindo' &&
         job.status !== 'preparando')) {
      return snapshotPreAtual();
    }
    job.pausado = true;
    job.status = 'pausado';
    if (job.ativoDesde) {
      job.tempoAtivoMs += Date.now() - job.ativoDesde;
      job.ativoDesde = null;
    }
    /* Não cancela o trecho em síntese nem a fila do play: o trecho
       atual termina, entra no cache e as vias esperam aqui. */
    persistirPre(job, true);
    emitirPre(job, true);
    return snapshotPre(job);
  }
  function continuarPre(onProgress) {
    var job = preJob;
    if (job && job.pausado && !job.cancelado && !job.erro) {
      if (onProgress) job.ouvintes.push(onProgress);
      job.pausado = false;
      job.status = job.fase === 'conferindo' ? 'conferindo' : 'gerando';
      job.ativoDesde = Date.now();
      job.ultimoFeitoAtivoEm = tempoAtivoPre(job);
      liberarEsperaPre(job);
      persistirPre(job, true);
      emitirPre(job, true);
      ligarTickerPre(job);
      return job.promise;
    }
    var salvo = snapshotPreAtual();
    if (!salvo || !salvo.retomavel) {
      return Promise.reject(new Error(
        'Não há preparação para continuar agora.'));
    }
    /* Retomar do checkpoint (cancelado/erro/interrompido/reload):
       roda de novo conferindo o cache, então o que já ficou
       guardado é pulado e o % volta a ser o real, sem ressintetizar. */
    preJob = null;
    return iniciarPre(
      { id: salvo.livroId, titulo: salvo.titulo || '',
        capituloAtual: salvo.capitulo, fraseAtual: salvo.frase || 0 },
      salvo.escopo, onProgress,
      { capitulo: salvo.capitulo, frase: salvo.frase || 0,
        vozId: salvo.vozId, marcado: salvo.marcado,
        assada: typeof salvo.assada === 'number' ? salvo.assada : undefined });
  }
  function cancelarPre() {
    var job = preJob;
    if (!job || job.status === 'pronto' || job.status === 'cancelado' ||
        job.status === 'erro') {
      return snapshotPreAtual();
    }
    job.cancelado = true;
    job.pausado = false;
    job.status = 'cancelando';
    preGeracaoCancelada = true;
    liberarEsperaPre(job);
    cancelQueuedMotors({ origens: ['pregerar'] });
    persistirPre(job, true);
    emitirPre(job, true);
    return snapshotPre(job);
  }
  function descartarPre() {
    if (preJob && (preJob.status === 'gerando' ||
        preJob.status === 'conferindo' || preJob.status === 'pausado')) {
      return snapshotPreAtual();
    }
    preJob = null;
    prePersistida = null;
    state.preGeracao = null;
    try { localStorage.removeItem(PRE_KEY); } catch (e) {}
    emit();
    return null;
  }
  /* Marcar para manter: o áudio deste livro (ou capítulo) sai por
     último na poda LRU. Vale para o que já está guardado e para o
     job em andamento. */
  function marcarPre(livroId, capitulo, marcado) {
    if (preJob && String(preJob.livroId) === String(livroId)) {
      preJob.marcado = !!marcado;
      persistirPre(preJob, true);
      emitirPre(preJob, true);
    }
    return carregarIndiceTamanhos().then(function (indice) {
      var mudou = 0;
      indice.forEach(function (meta) {
        if (meta && meta.l != null &&
            String(meta.l) === String(livroId) &&
            (capitulo == null || meta.c === capitulo)) {
          meta.m = !!marcado;
          mudou++;
        }
      });
      if (mudou) agendarPersistirIndice();
      return mudou;
    }).catch(function () { return 0; });
  }

  var Player = {
    state: state,

    // Classificação/decisão da seção de um capítulo do livro atual
    // (para a lista de capítulos mostrar categoria/confiança/estado).
    secaoDoCapitulo: function (indice) {
      if (!chapters[indice]) return null;
      var info = infoSecao(indice);
      info.decisao = decisaoCapitulo(indice, false);
      info.escolha = book && book.secoesEscolhas
        ? (book.secoesEscolhas[String(indice)] || null) : null;
      return info;
    },

    init: function (options) {
      onState = options && options.onState ? options.onState : null;
      onError = options && options.onError ? options.onError : null;
      onPerguntarSecao = options && options.onPerguntarSecao
        ? options.onPerguntarSecao : null;
      onSecaoPulada = options && options.onSecaoPulada
        ? options.onSecaoPulada : null;
      bindMediaSessionHandlers();
      if (synth && synth.addEventListener) {
        synth.addEventListener('voiceschanged', function () { emit(); });
      }
      /* Checkpoint da preparação: pausado/cancelado/pronto voltam
         como estado visível; rodando quando a página morreu volta
         'interrompido' e retoma sozinho conferindo o cache (o que
         já ficou guardado é pulado). Pausado pela pessoa NÃO
         retoma sozinho. */
      state.preGeracao = snapshotPreAtual();
      emit();
      if (state.preGeracao &&
          state.preGeracao.status === 'interrompido' &&
          (!options || options.retomarPreGeracao !== false)) {
        setTimeout(function () {
          if (preJob) return;
          continuarPre().catch(function () {
            state.preGeracao = snapshotPreAtual();
            emit();
          });
        }, 800);
      }
      return Player;
    },

    // play(book, capitulo?, frase?, opcoes?) — sem posição explícita,
    // respeita o ajuste retomarAoAbrir: ligado retoma de onde parou,
    // desligado começa do início. Capítulo/frase explícitos sempre
    // vencem. opcoes.explicito = a pessoa tocou nesta seção/capítulo
    // (ouve mesmo se for créditos/sumário); sem isso, começar no
    // início de uma seção fora da história segue a regra dela
    // (pular com aviso / perguntar). Retomar no meio dela ouve.
    play: function (bookToPlay, capitulo, frase, opcoes) {
      opcoes = opcoes || {};
      if (!bookToPlay) return Promise.resolve(false);
      unlockNeuralAudio();
      /* Play NÃO joga fora aquecimento/cache nem cancela a fila:
         prioridade resolve (pedaço atual fura a fila) e o que já
         foi sintetizado em fundo é exatamente o que vai tocar. */
      failedNeuralVoices = {};
      failedNeuralMotors = {};
      failedAte = {};
      autoplayBlocked = false;
      limparFallback();
      pausaRetomavel = null;
      inicioPendente = null; // play explícito define a posição
      var token = ++playToken;
      var sameBook = book && book.id === bookToPlay.id && chapters.length;
      book = bookToPlay;
      var load = sameBook
        ? Promise.resolve(chapters)
        : A.DB.getChapters(book.id).then(function (list) {
            if (token !== playToken) return chapters;
            chapters = list || [];
            prepared.clear();
            return chapters;
          });
      return load.then(function () {
        if (token !== playToken) return false;
        /* Confere o registro contra o OPFS antes de prometer voz
           baixada (arquivo despejado pelo navegador volta a pedir
           download), com teto para não segurar o play. */
        var conferencias = [];
        if (A.PiperVoices && A.PiperVoices.refresh) {
          conferencias.push(A.PiperVoices.refresh().catch(function () {}));
        }
        if (A.KokoroVoices && A.KokoroVoices.refresh) {
          conferencias.push(A.KokoroVoices.refresh().catch(function () {}));
        }
        return Promise.race([
          Promise.all(conferencias),
          new Promise(function (r) { setTimeout(r, 2500); })
        ]);
      }).then(function () {
        if (token !== playToken) return false;
        prepararFallbackDownload();
        if (neuralVoiceId() || vozesCatalogoBaixadas().length) return null;
        return Voices.ready();
      }).then(function () {
        if (token !== playToken) return false;
        prepararFallbackDownload();
        var semDownload = catalogoSemDownload();
        if (semDownload && !neuralVoiceId()) throw new Error(semDownload);
        if (!neuralVoiceId() && !findVoice(vozEscolhidaId())) {
          throw new Error(noVoiceMessage());
        }
        if (!chapters.length) {
          throw new Error('Este livro não tem capítulos salvos para ler.');
        }
        if (state.capaUrl && state.bookId !== book.id) {
          try { URL.revokeObjectURL(state.capaUrl); } catch (e) {}
          state.capaUrl = '';
        }
        state.bookId = book.id;
        state.titulo = book.titulo || '';
        state.autor = book.autor || '';
        if (book.capaBlob && !state.capaUrl) {
          try { state.capaUrl = URL.createObjectURL(book.capaBlob); } catch (e) {}
        }
        state.velocidade = clamp(
          Number(book.velocidade) || Number(settings().velocidadePadrao) || 1, 0.5, 3);
        var retomar = settings().retomarAoAbrir !== false;
        state.capitulo = clamp(
          typeof capitulo === 'number' ? capitulo
            : retomar ? (book.capituloAtual || 0) : 0,
          0, chapters.length - 1);
        syncChapterState();
        state.frase = clamp(
          typeof frase === 'number' ? frase
            : typeof capitulo === 'number' ? 0
            : retomar ? (book.fraseAtual || 0) : 0,
          0, Math.max(0, state.totalFrases - 1));
        if (book.status === 'OUVIDO' &&
            state.capitulo === chapters.length - 1 &&
            state.frase >= state.totalFrases - 1 &&
            typeof capitulo !== 'number') {
          state.capitulo = 0;
          state.frase = 0;
          syncChapterState();
          book.status = 'OUVINDO';
        }
        prepareAhead();
        generation++;
        consecutiveErrors = 0;
        fastEnds = 0;
        state.erro = '';
        stopNeuralAudio();
        neuralAtual = null;
        if (synth) synth.cancel();
        startKeepAlive();
        pendenteDecisaoSecao = -1;
        if (opcoes.explicito || state.frase > 0) {
          saveProgress();
          speakCurrent();
          return true;
        }
        // Começo de capítulo: seção fora da história pode ser
        // pulada (com aviso) ou gerar a pergunta antes de narrar.
        resolvendoSecao = true;
        return resolverSecoes(state.capitulo, { token: token })
          .then(function (destino) {
            resolvendoSecao = false;
            if (token !== playToken || destino === -1) return false;
            if (destino >= chapters.length) {
              // Tudo o que restava era seção pulável: fica no fim,
              // pausado e avisado — nunca silêncio sem explicação.
              state.capitulo = chapters.length - 1;
              syncChapterState();
              state.frase = Math.max(0, state.totalFrases - 1);
              state.tocando = false;
              saveProgress();
              emit();
              return true;
            }
            if (destino !== state.capitulo) {
              state.capitulo = destino;
              state.frase = 0;
              syncChapterState();
              prepareAhead();
            }
            saveProgress();
            speakCurrent();
            return true;
          });
      });
    },

    toggle: function () {
      if (!book) return Promise.resolve(false);
      if (state.tocando) {
        Player.pause();
        return Promise.resolve(false);
      }
      unlockNeuralAudio();
      autoplayBlocked = false;
      if (state.erro) {
        failedNeuralVoices = {};
        failedNeuralMotors = {};
        failedAte = {};
        if (!pausaRetomavel) limparFallback();
      }
      consecutiveErrors = 0;
      fastEnds = 0;
      state.erro = '';
      startKeepAlive();
      /* Retomada com offset: mesmo áudio, mesmo ponto, sem
         ressintetizar (pause e autoplay recusado caem aqui). */
      var pausa = pausaRetomavel;
      if (pausa && pausa.cap === state.capitulo && pausa.fra === state.frase &&
          pausa.vozId === neuralVoiceId()) {
        pausaRetomavel = null;
        var ch = currentChapter();
        var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
        var texto = prepared.get(pausa.cap + ':' + pausa.fra) ||
          normalize(ch.frases[pausa.fra]);
        var gen = ++generation;
        speakNeural(texto, ch, gen, { pedacos: pausa.pedacos,
          indice: pausa.indice, blobRetomada: pausa.blob,
          urlRetomada: pausa.url, offsetSegundos: pausa.offsetSegundos,
          offsetFrac: pausa.offsetFrac || 0,
          retomada: true });
        return Promise.resolve(true);
      }
      pausaRetomavel = null;
      /* Parou (sono) no começo de uma seção duvidosa: pergunta
         antes de narrar, igual ao avanço natural. */
      if (pendenteDecisaoSecao === state.capitulo && state.frase === 0 &&
          decisaoCapitulo(state.capitulo, false) !== 'ouvir') {
        pendenteDecisaoSecao = -1;
        resolvendoSecao = true;
        var tokenToggle = playToken;
        return resolverSecoes(state.capitulo, { token: tokenToggle })
          .then(function (destino) {
            resolvendoSecao = false;
            if (tokenToggle !== playToken || destino === -1) return false;
            if (destino >= chapters.length) { terminarLivro(); return true; }
            if (destino !== state.capitulo) {
              state.capitulo = destino;
              state.frase = 0;
              syncChapterState();
              prepareAhead();
            }
            saveProgress();
            speakCurrent();
            return true;
          });
      }
      pendenteDecisaoSecao = -1;
      /* Seek/skip feito pausado (ou pause da voz do navegador):
         retoma do ponto registrado, não do começo da frase. */
      speakCurrent({ inicioChars: consumirInicioPendente() });
      return Promise.resolve(true);
    },

    pause: function () {
      playToken++;
      pauseInternal({ manterAudio: true });
      saveProgress();
      emit();
    },

    stop: function () {
      playToken++;
      pauseInternal();
      saveProgress();
      emit();
    },

    seekSentence: function (i) {
      var ch = currentChapter();
      if (!ch) return;
      pendenteDecisaoSecao = -1; // ponto escolhido pela pessoa
      state.frase = clamp(Math.round(Number(i) || 0), 0, Math.max(0, ch.frases.length - 1));
      saveProgress();
      restartIfPlaying();
    },

    /* Posição em segundos dentro do capítulo (Media Session). */
    seekTime: function (segundos) {
      var ch = currentChapter();
      if (!ch) return;
      var alvoChars = Math.max(0, Number(segundos) || 0) *
        CHARS_PER_SECOND * velocidadeTotal();
      var acumulado = 0;
      for (var i = 0; i < ch.frases.length; i++) {
        if (acumulado + ch.frases[i].length >= alvoChars) {
          state.frase = i;
          saveProgress();
          restartIfPlaying({ inicioChars: Math.max(0, alvoChars - acumulado) });
          return;
        }
        acumulado += ch.frases[i].length;
      }
      state.frase = Math.max(0, ch.frases.length - 1);
      saveProgress();
      restartIfPlaying();
    },

    /* Avança/volta segundos a partir do OFFSET atual na frase
       (não do começo dela), atravessando frases e capítulos. */
    skip: function (segundos) {
      if (!chapters.length) return;
      var deltaChars = (Number(segundos) || 0) *
        CHARS_PER_SECOND * velocidadeTotal();
      var cap = state.capitulo;
      var fra = state.frase;
      var dentro = offsetAtualChars() + deltaChars;
      while (true) {
        var ch = chapters[cap];
        if (!ch) break;
        var len = (ch.frases[fra] || '').length;
        if (dentro >= 0 && dentro < len) break;
        if (dentro >= len) {
          dentro -= len;
          fra++;
          if (fra >= ch.frases.length) {
            if (cap + 1 >= chapters.length) { fra = ch.frases.length - 1; dentro = 0; break; }
            cap++; fra = 0;
          }
        } else {
          fra--;
          if (fra < 0) {
            if (cap === 0) { fra = 0; dentro = 0; break; }
            cap--;
            fra = Math.max(0, chapters[cap].frases.length - 1);
          }
          dentro += (chapters[cap].frases[fra] || '').length;
        }
      }
      state.capitulo = cap;
      state.frase = fra;
      pendenteDecisaoSecao = -1; // navegação explícita ouve onde pousou
      syncChapterState();
      prepareAhead();
      saveProgress();
      restartIfPlaying({ inicioChars: Math.max(0, Math.floor(dentro)) });
    },

    /* Velocidade vale NA HORA: áudio neural só muda o
       playbackRate (sem ressintetizar nem perder o ponto);
       voz do navegador relê do ponto estimado em diante. */
    setSpeed: function (v) {
      var nova = clamp(Number(v) || 1, 0.5, 3);
      if (nova === state.velocidade) return;
      state.velocidade = nova;
      saveProgress();
      Player.aplicarRitmo();
    },
    aplicarRitmo: function () {
      if (!state.tocando) { emit(); return; }
      if (neuralAtual && neuralAtual.audio) {
        neuralAtual.audio.playbackRate = taxaReproducao(neuralAtual.blob);
        atualizarPosicaoMedia();
        emit();
        return;
      }
      if (webspeechAtual) {
        var dentro = offsetAtualChars();
        generation++;
        if (synth) synth.cancel();
        speakCurrent({ inicioChars: dentro });
        return;
      }
      restartIfPlaying({ inicioChars: offsetAtualChars() });
    },

    setVoice: function (id) {
      if (isExpressiveId(id)) id = 'kokoro:dora';
      if (book && id) book.vozId = id;
      unlockNeuralAudio();
      failedNeuralVoices = {};
      failedNeuralMotors = {};
      failedAte = {};
      autoplayBlocked = false;
      limparFallback();
      watchdogReinicios = 0;
      /* Cancela a fila da voz antiga (play/prefetch/aquecer): sem
         isso a voz nova esperava sínteses abandonadas em série na
         fila serial do motor ("troquei a voz e ficou só
         processando"). A preparação visível NÃO é cancelada:
         ela continua na voz escolhida quando começou (prioridade
         0, o play fura) e a pessoa pausa/cancela na tela dela.
         Worker e cache ficam: sessão quente continua valendo. */
      cancelQueuedMotors({ origens: ['play', 'prefetch', 'aquecer'],
        vozDiferenteDe: id });
      /* Trocar de voz não perde o ponto: tocando relê dali na voz
         nova; pausado o ponto vira pendente para o próximo play. */
      var dentroVoz = offsetAtualChars();
      generation++;
      stopNeuralAudio();
      neuralAtual = null;
      pausaRetomavel = null;
      if (synth) synth.cancel();
      state.gerando = false;
      consecutiveErrors = 0;
      fastEnds = 0;
      state.erro = '';
      if (state.tocando) speakCurrent({ inicioChars: dentroVoz });
      else registrarInicioPendente(dentroVoz);
      emit();
    },

    unlock: function () { unlockNeuralAudio(); },
    tierAparelho: tierAparelho,

    /* Pré-geração offline: sintetiza capítulo/livro inteiro agora
       (no Wi-Fi/tomada, sem pressa) e guarda no cache de áudio.
       Depois, ouvir é só tocar arquivo — zero síntese em tempo
       real, zero engasgo, funciona em modo avião com a voz
       baixada. Progresso por caractere; cancelável. */
    /* Aquecimento + pré-geração em fundo: ao abrir o app, abrir o
       livro ou importar, o motor da voz baixada carrega já (ler
       92 MB do OPFS + criar sessão é a parte lenta) e os primeiros
       pedaços da posição atual são sintetizados para o cache de
       áudio. Quando a pessoa toca em ouvir, é só reproduzir
       arquivo — sem "Preparando a voz…" longo. Para na hora se a
       narração começar (a fila serial é de quem está ouvindo). */
    aquecer: function (livro) {
      if (state.tocando) return Promise.resolve(false);
      /* Preparação visível rodando já é o aquecimento com dono:
         não enfileirar outra frente disputando o motor. */
      if (preJob && (preJob.status === 'gerando' ||
          preJob.status === 'conferindo' ||
          preJob.status === 'preparando')) {
        return Promise.resolve(false);
      }
      var vozId = vozEscolhidaId();
      if (!vozCatalogoBaixada(vozId)) {
        var baixadas = vozesCatalogoBaixadas();
        if (!baixadas.length) return Promise.resolve(false);
        vozId = baixadas[0];
      }
      /* Dedupe: abrir app/livro/importar e voltar à aba chamavam
         aquecer de novo e duplicavam ensureVoice/pré-geração. */
      var chave = vozId + '|' + (livro ? livro.id : '') + '|' +
        (livro ? (livro.capituloAtual || 0) + ':' + (livro.fraseAtual || 0) : '');
      if (aquecimentoAtual && aquecimentoAtual.chave === chave &&
          Date.now() - aquecimentoAtual.em < 120000) {
        return aquecimentoAtual.promise;
      }
      var seq = ++aquecimentoSeq;
      var promessa = aquecerInterno(livro, vozId, seq);
      aquecimentoAtual = { chave: chave, promise: promessa, em: Date.now() };
      promessa.catch(function () {
        if (aquecimentoAtual && aquecimentoAtual.promise === promessa) {
          aquecimentoAtual = null;
        }
      });
      return promessa;
    },
    /* Preparação visível: estimar antes, preparar capítulo/livro/
       janela separados, pausar/continuar/cancelar, estado detalhado
       (state.preGeracao / onProgress(feitos,total,snapshot)) e
       checkpoint que retoma após reload pulando o cache. */
    estimarPreGeracao: estimarPreGeracao,
    estadoPreGeracao: function () { return snapshotPreAtual(); },
    pausarPreGeracao: function () { return pausarPre(); },
    continuarPreGeracao: function (onProgress) {
      return continuarPre(onProgress);
    },
    cancelarPreGeracao: function () { return cancelarPre(); },
    descartarPreGeracao: function () { return descartarPre(); },
    marcarAudioCache: function (livroId, capitulo, marcado) {
      return marcarPre(livroId, capitulo, marcado);
    },
    preGerar: function (livro, escopo, onProgress, opcoes) {
      return iniciarPre(livro, escopo, onProgress, opcoes);
    },
    exportarTarefasColab: function (livro, escopo, vozId) {
      return A.DB.getChapters(livro.id).then(function (lista) {
        var normalize = A.Text ? A.Text.normalizeForSpeech
          : function (t) { return t; };
        var atual = livro.capituloAtual || 0;
        var tarefas = [];
        (lista || []).forEach(function (c, ci) {
          if (escopo === 'capitulo' && ci !== atual) return;
          (c.frases || []).forEach(function (frase, fi) {
            var texto = normalize(frase);
            if (!texto || !/[A-Za-zÀ-ÿ0-9]/.test(texto)) return;
            tarefas.push({ capitulo: ci, capituloTitulo: c.titulo || '',
              frase: fi, texto: texto });
          });
        });
        /* Velocidade 1 no pacote; na volta toca em qualquer
           velocidade (chave do Colab não leva velocidade). */
        return { formato: 'audiolivros-colab-tarefas-v1',
          livro: livro.titulo || '', autor: livro.autor || '',
          vozId: vozId, velocidade: 1, tarefas: tarefas };
      });
    },
    importarPacoteColab: function (manifesto, lerArquivo, onProgress) {
      var itens = (manifesto && manifesto.itens) || [];
      var vozId = manifesto && manifesto.vozId;
      if (!vozId || !itens.length || itens.length > 20000 ||
          !(A.KokoroVoices && A.KokoroVoices.isKokoro(vozId))) {
        return Promise.reject(new Error('Pacote sem manifesto válido.'));
      }
      var feitos = 0, recusados = 0;
      function audioValido(bytes) {
        if (!bytes || bytes.length < 512 || bytes.length > 16 * 1024 * 1024) {
          return false;
        }
        var b = bytes;
        return (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || // ID3
          (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) ||              // MP3
          (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) || // RIFF
          (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53);   // OggS
      }
      function passo(i) {
        if (i >= itens.length) return Promise.resolve(feitos);
        var item = itens[i];
        var nome = String((item && item.arquivo) || '');
        if (!nome || nome.indexOf('..') >= 0 || nome.charAt(0) === '/' ||
            !item.texto || String(item.texto).length > 5000) {
          recusados++;
          if (onProgress) { try { onProgress(i + 1, itens.length); } catch (e) {} }
          return passo(i + 1);
        }
        return lerArquivo(nome).then(function (bytes) {
          var dados = bytes instanceof Uint8Array ? bytes
            : new Uint8Array(bytes || []);
          if (!audioValido(dados)) { recusados++; return null; }
          return chaveColab(vozId, String(item.texto)).then(function (chave) {
            var tipo = dados[0] === 0x52 ? 'audio/wav'
              : dados[0] === 0x4f ? 'audio/ogg' : 'audio/mpeg';
            return audioCacheGravar(chave, new Blob([dados], { type: tipo }))
              .then(function (ok) { if (ok) feitos++; else recusados++; });
          });
        }).catch(function () { recusados++; }).then(function () {
          if (onProgress) {
            try { onProgress(i + 1, itens.length); } catch (e) {}
          }
          return passo(i + 1);
        });
      }
      return passo(0).then(function () {
        if (!feitos) {
          throw new Error('Nenhuma frase do pacote entrou no cache ' +
            '(arquivo inválido ou sem espaço neste aparelho).');
        }
        return { importados: feitos, recusados: recusados,
                 total: itens.length, vozId: vozId };
      });
    },
    /* Espaço pelo índice de metadados (reconciliarCacheAudio):
       nenhum blob conhecido é lido para somar tamanho. */
    espacoAudioCache: function () {
      if (!self.caches) {
        return Promise.resolve({ itens: 0, bytes: 0,
          tetoBytes: CACHE_MAX_BYTES });
      }
      return Promise.all([reconciliarCacheAudio(AUDIO_CACHE),
        reconciliarCacheAudio(AUDIO_CACHE_LEGADO)])
        .then(function (partes) {
          var protegidosBytes = 0, protegidosItens = 0;
          partes.forEach(function (info) {
            (info.metas || []).forEach(function (meta, i) {
              if (nivelProtecaoCache(meta) > 0) {
                protegidosBytes += info.tamanhos[i] || 0;
                protegidosItens++;
              }
            });
          });
          var bytesAudio = partes[0].total + partes[1].total;
          return atualizarTetoCache(bytesAudio).then(function (teto) {
            return { itens: partes[0].keys.length + partes[1].keys.length,
                     bytes: bytesAudio,
                     tetoBytes: teto,
                     quotaBytes: quotaCacheInfo.quotaBytes,
                     usoBytes: quotaCacheInfo.usoBytes,
                     persistente: quotaCacheInfo.persistente,
                     protegidosBytes: protegidosBytes,
                     protegidosItens: protegidosItens };
          });
        })
        .catch(function () {
          return { itens: 0, bytes: 0, tetoBytes: CACHE_MAX_BYTES };
        });
    },
    limparAudioCache: function () {
      neuralCache.clear();
      neuralProntos.clear();
      if (!preJob || preJob.status === 'pronto' ||
          preJob.status === 'cancelado' || preJob.status === 'erro') {
        descartarPre();
      }
      if (!self.caches) return Promise.resolve(false);
      if (indicePersistirTimer) {
        clearTimeout(indicePersistirTimer);
        indicePersistirTimer = null;
      }
      indiceTamanhos = new Map();
      indiceCarregando = null;
      /* Espera persistência em voo para o índice não ressuscitar
         depois da limpeza; metadado apaga junto com o áudio. */
      return indicePersistirFila.then(function () {
        return Promise.all([caches.delete(AUDIO_CACHE),
          caches.delete(AUDIO_CACHE_LEGADO),
          caches.delete(AUDIO_META_CACHE)]);
      })
        .then(function () { return Player.espacoAudioCache(); })
        .then(function (espaco) { return espaco.itens === 0; })
        .catch(function () { return false; });
    },

    // minutos > 0: timer; -1: fim do capítulo; null/0: desliga.
    setSleep: function (minutos) {
      if (sleepInterval) { clearInterval(sleepInterval); sleepInterval = null; }
      if (minutos === -1) {
        sleepDeadline = null;
        state.sonoRestanteMs = null;
        state.sonoFimCapitulo = true;
      } else if (minutos && minutos > 0) {
        sleepDeadline = Date.now() + minutos * 60000;
        state.sonoRestanteMs = minutos * 60000;
        state.sonoFimCapitulo = false;
        startSleepTicker();
      } else {
        sleepDeadline = null;
        state.sonoRestanteMs = null;
        state.sonoFimCapitulo = false;
      }
      if (neuralAudio) neuralAudio.volume = sleepVolume();
      emit();
    }
  };

  A.Player = Player;
  A.Voices = Voices;
})();
