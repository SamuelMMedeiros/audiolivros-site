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
      utterance.rate = clamp(Number(s.ritmoVoz) || 1, 0.5, 2);
      utterance.pitch = clamp(Number(s.tomVoz) || 1, 0, 2);
      utterance.onend = function () {
        if (previewId === wanted) previewId = null;
      };
      utterance.onerror = function (event) {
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
      return sintetizarOnlineRapida(id, SAMPLE_TEXT, 1);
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
    gerandoDesde: 0          // início da espera (contador na tela)
  };

  var onState = null;
  var onError = null;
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
  var failedNeuralVoices = {}; // vozes que falharam/demoraram nesta sessão
  var failedNeuralMotors = {};
  var warmNeuralMotors = {};
  var autoplayBlocked = false;
  var audioUnlocked = false;
  var fallbackVoiceId = '';    // voz baixada assumindo quando a escolhida falha
  var fallbackTemporario = false; // Piper imediata enquanto o Kokoro aquece
  var neuralWatchdog = null;   // destrava síntese que nunca vira som
  var gerandoTicker = null;    // contador "Preparando a voz… Ns"
  function startGerandoTicker() {
    if (gerandoTicker) return;
    gerandoTicker = setInterval(function () {
      if (state.gerando) emit();
      else { clearInterval(gerandoTicker); gerandoTicker = null; }
    }, 1000);
  }
  var unsavedSeconds = 0;
  var preGeracaoCancelada = false;
  var aquecimentoSeq = 0; // só o aquecimento mais novo pré-gera
  /* ---- Tiers por capacidade do aparelho ----
     Nenhum aparelho fica de fora: fraco narra com a voz leve
     (Piper) e pedaços maiores/pré-geração funda; forte usa
     Kokoro com pedaço menor e resposta rápida. A medida real
     de síntese (ms por caractere, guardada) rebaixa o tier se
     o papel prometer mais que o aparelho entrega. */
  var tierCache = null;
  function rtfGuardado(motor) {
    try { return Number(localStorage.getItem('audiolivros_rtf_' + motor)) || 0; }
    catch (e) { return 0; }
  }
  function tierAparelho() {
    if (tierCache) return tierCache;
    var cores = navigator.hardwareConcurrency || 2;
    var mem = navigator.deviceMemory || 0; // 0 = navegador não conta
    var nivel = 'medio';
    if (cores >= 8 && (mem === 0 || mem >= 4) && self.crossOriginIsolated) nivel = 'forte';
    else if (cores <= 4 || (mem && mem <= 2)) nivel = 'fraco';
    var rtf = rtfGuardado('kokoro');
    if (rtf > 70 && nivel === 'forte') nivel = 'medio';
    if (rtf > 110) nivel = 'fraco';
    var params = {
      forte: { primeiro: 48, resto: 240, prefetch: 2 },
      medio: { primeiro: 44, resto: 200, prefetch: 2 },
      fraco: { primeiro: 40, resto: 320, prefetch: 3 }
    }[nivel];
    tierCache = { nivel: nivel, cores: cores, memoriaGB: mem,
      primeiro: params.primeiro, resto: params.resto, prefetch: params.prefetch };
    return tierCache;
  }
  /* Cache de áudio gerado (Cache Storage): frase já narrada volta
     instantânea em qualquer aparelho, sem sintetizar de novo.
     Chave é hash de voz+texto+velocidade — texto do livro não
     fica guardado na chave. Teto de itens com poda simples. */
  function hashTexto(s) {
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
  var AUDIO_CACHE = 'audiolivros-audio-v1';
  function audioCacheLer(chave) {
    if (!self.caches) return Promise.resolve(null);
    return caches.open(AUDIO_CACHE)
      .then(function (c) { return c.match('/__audio/' + chave); })
      .then(function (r) { return r ? r.blob() : null; })
      .catch(function () { return null; });
  }
  function audioCacheGravar(chave, blob) {
    if (!self.caches || !blob) return;
    caches.open(AUDIO_CACHE).then(function (c) {
      return c.put('/__audio/' + chave, new Response(blob))
        .then(function () { return c.keys(); })
        .then(function (keys) {
          if (keys.length <= 3000) return null;
          return Promise.all(keys.slice(0, keys.length - 3000)
            .map(function (k) { return c.delete(k); }));
        });
    }).catch(function () {});
  }


  function emit() {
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
    } catch (e) { /* Media Session é bônus, nunca quebra a leitura */ }
  }

  function bindMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    var set = function (action, handler) {
      try { navigator.mediaSession.setActionHandler(action, handler); }
      catch (e) { /* ação não suportada neste navegador */ }
    };
    set('play', function () { Player.toggle(); });
    set('pause', function () { Player.pause(); });
    set('stop', function () { Player.stop(); });
    set('seekbackward', function (details) {
      Player.skip(-(details.seekOffset || settings().passoVoltar || 15));
    });
    set('seekforward', function (details) {
      Player.skip(details.seekOffset || settings().passoAvancar || 15);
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
    }, 10000);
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
  /* Vozes do catálogo já baixadas, em ordem de preferência para
     assumir a narração quando a escolhida falha/demora ou ainda
     não foi baixada. Piper primeiro: motor menor e mais rápido
     para destravar o áudio no celular. */
  function vozesCatalogoBaixadas() {
    var ids = [];
    ['piper:faber', 'piper:cadu', 'piper:jeff', 'piper:edresson',
     'kokoro:dora', 'kokoro:alex', 'kokoro:contador',
     'kokoro:mistura', 'kokoro:dora-personalizada',
     'vox:marina', 'qwen:sofia', 'qwen:nicolau', 'qwen:rafael',
     'vox:rafael'].forEach(function (id) {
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
  function prepararFallbackDownload() {
    var id = vozEscolhidaId();
    if (isOnlineRapida(id)) {
      if (onlineRapidoPermitido() && !failedNeuralVoices[id]) {
        if (!fallbackTemporario) fallbackVoiceId = '';
        return;
      }
      var locais = vozesCatalogoBaixadas();
      if (locais.length && !fallbackVoiceId) {
        fallbackVoiceId = locais[0];
        var msgOnline = nomeVozCatalogo(id) + (onlineRapidoPermitido()
          ? ' falhou agora; continuei com ' : ' está desligada; continuei com ') +
          nomeVozCatalogo(fallbackVoiceId) + ', baixada neste aparelho.';
        state.erro = msgOnline;
        if (onError) { try { onError(msgOnline); } catch (e) {} }
      }
      return;
    }
    var ehCatalogo = (A.KokoroVoices && A.KokoroVoices.isKokoro(id)) ||
      (A.PiperVoices && A.PiperVoices.isNeural(id));
    if (!ehCatalogo) { fallbackVoiceId = ''; return; }
    if (vozCatalogoBaixada(id)) {
      if (!failedNeuralVoices[id] && !failedNeuralMotors[motorKey(id)]) {
        // Som imediato: Kokoro ainda frio (sessão não criada) pode
        // levar dezenas de segundos na primeira frase. Se há Piper
        // baixada, ela começa já e o Kokoro aquece em segundo plano;
        // quando estiver pronto, a próxima frase volta para a voz
        // escolhida (speakCurrent confere). Sem Piper, segue Kokoro.
        var kokoroFrio = motorKey(id) === 'kokoro' && A.KokoroVoices &&
          ((A.KokoroVoices.isWarm && !A.KokoroVoices.isWarm() &&
            !warmNeuralMotors.kokoro) || tierAparelho().nivel === 'fraco');
        var piperPronta = vozesCatalogoBaixadas().filter(function (x) {
          return motorKey(x) === 'piper';
        })[0];
        if (kokoroFrio && piperPronta && !fallbackVoiceId) {
          fallbackVoiceId = piperPronta;
          fallbackTemporario = true;
          var msgFrio = nomeVozCatalogo(id) + ' está aquecendo neste ' +
            'aparelho; comecei já com ' + nomeVozCatalogo(piperPronta) +
            ' e volto para ela assim que estiver pronta.';
          state.erro = msgFrio;
          if (onError) { try { onError(msgFrio); } catch (e) {} }
          if (A.KokoroVoices.ensureVoice) {
            /* Aquecer já competia por CPU com a Piper que acabou de
               começar (carregar 92 MB + criar sessão = engasgo nos
               primeiros pedaços). Espera a Piper firmar o ritmo. */
            var idAquecer = id;
            setTimeout(function () {
              if (!state.tocando) return;
              A.KokoroVoices.ensureVoice(idAquecer).then(function () {
                warmNeuralMotors.kokoro = true;
              }).catch(function () {});
            }, 6000);
          }
          return;
        }
        if (!fallbackTemporario) fallbackVoiceId = '';
      }
      return;
    }
    if (fallbackVoiceId && vozCatalogoBaixada(fallbackVoiceId)) return;
    var baixadas = vozesCatalogoBaixadas();
    if (!baixadas.length) return;
    fallbackVoiceId = baixadas[0];
    var msg = nomeVozCatalogo(id) + ' ainda não foi baixada neste aparelho; ' +
      'continuei com ' + nomeVozCatalogo(fallbackVoiceId) +
      ', que já está baixada. Baixe a escolhida em Vozes quando quiser.';
    state.erro = msg;
    if (onError) { try { onError(msg); } catch (e) {} }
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
        'aparelho. Toque no chip Voz no player (ou abra Vozes) e baixe uma ' +
        'vez, de preferência no Wi-Fi.';
    }
    if (A.PiperVoices && A.PiperVoices.isNeural(id) &&
        !A.PiperVoices.isDownloaded(id)) {
      return 'A voz escolhida ainda não foi baixada neste aparelho. ' +
        'Toque no chip Voz no player (ou abra Vozes) e baixe uma vez, ' +
        'de preferência no Wi-Fi.';
    }
    return '';
  }
  function neuralVoiceId() {
    if (autoplayBlocked) return '';
    if (fallbackVoiceId && vozCatalogoBaixada(fallbackVoiceId) &&
        !failedNeuralVoices[fallbackVoiceId]) return fallbackVoiceId;
    var id = vozEscolhidaId();
    if (failedNeuralVoices[id]) return '';
    return vozCatalogoBaixada(id) ? id : '';
  }
  function sintetizarOnlineRapida(id, text, speed) {
    if (!onlineRapidoPermitido()) {
      return Promise.reject(new Error('processamento online desligado'));
    }
    var controle = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controle ? setTimeout(function () { controle.abort(); }, 15000) : null;
    return fetch('/.netlify/functions/tts-rapido', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json',
        'X-Audiolivros-Consentimento': 'online-rapido' },
      body: JSON.stringify({ texto: text, voz: id, velocidade: speed }),
      signal: controle ? controle.signal : undefined
    }).then(function (r) {
      if (timer) clearTimeout(timer);
      if (!r.ok) throw new Error('voz online indisponível (' + r.status + ')');
      return r.blob();
    }).catch(function (e) {
      if (timer) clearTimeout(timer);
      throw e;
    });
  }
  function sintetizarNeural(id, text, speed) {
    if (isOnlineRapida(id)) return sintetizarOnlineRapida(id, text, speed);
    if (A.KokoroVoices && A.KokoroVoices.isKokoro(id)) {
      return A.KokoroVoices.synthesize(id, text, speed);
    }
    return A.PiperVoices.synthesize(id, text, speed);
  }
  function resetNeuralMotor(id, motivo) {
    // Motor resetado está frio de novo: sem limpar o "warm", o
    // próximo cold start ganhava o watchdog curto e morria em loop.
    warmNeuralMotors[motorKey(id)] = false;
    if (isOnlineRapida(id)) return;
    var motor = A.KokoroVoices && A.KokoroVoices.isKokoro(id)
      ? A.KokoroVoices : A.PiperVoices;
    if (motor && motor.reset) {
      try { motor.reset(motivo); } catch (e) {}
    }
  }
  function neuralSpeed() {
    return clamp(state.velocidade * (Number(settings().ritmoVoz) || 1), 0.4, 3);
  }
  function neuralBlob(cap, fra, pedaco, text, vozId) {
    var key = vozId + ':' + (book ? book.id : '') + ':' + cap + ':' + fra +
      ':' + pedaco + ':' + neuralSpeed().toFixed(2) + ':' + text.length;
    if (!neuralCache.has(key)) {
      var chaveAudio = hashTexto(vozId + '|' + neuralSpeed().toFixed(2) + '|' + text);
      var promise = audioCacheLer(chaveAudio).then(function (guardado) {
        if (guardado && guardado.size) return guardado;
        var inicio = Date.now();
        return sintetizarNeural(vozId, text, neuralSpeed()).then(function (blob) {
          var msPorChar = (Date.now() - inicio) / Math.max(1, text.length);
          var motor = motorKey(vozId);
          var anterior = rtfGuardado(motor);
          try {
            localStorage.setItem('audiolivros_rtf_' + motor,
              String(anterior ? Math.round(anterior * 0.6 + msPorChar * 0.4)
                              : Math.round(msPorChar)));
          } catch (e) {}
          audioCacheGravar(chaveAudio, blob);
          return blob;
        });
      });
      // Falha não fica em cache: próxima tentativa gera de novo.
      promise.catch(function () { neuralCache.delete(key); });
      neuralCache.set(key, promise);
      if (neuralCache.size > 16) {
        var primeira = neuralCache.keys().next().value;
        if (primeira !== key) neuralCache.delete(primeira);
      }
    }
    return neuralCache.get(key);
  }
  function cancelQueuedMotors() {
    try { if (A.KokoroVoices && A.KokoroVoices.cancelQueued) A.KokoroVoices.cancelQueued(); } catch (e) {}
    try { if (A.PiperVoices && A.PiperVoices.cancelQueued) A.PiperVoices.cancelQueued(); } catch (e) {}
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
  /* Frase longa em pedaços curtos: o primeiro som sai sem esperar
     sintetizar a frase inteira (era o "mudo e travado" no POCO). */
  function splitNeuralText(text, vozId) {
    var limpo = String(text || '').replace(/\s+/g, ' ').trim();
    if (!limpo) return [];
    var pedacos = [];
    var resto = limpo;
    // Primeiro pedaço curto (~80): o primeiro som sai rápido mesmo
    // com o motor lento. Os seguintes são maiores (~240): cada
    // chamada de síntese paga fonemização+inferência, e pedaço
    // pequeno demais fazia a geração perder para a reprodução
    // (engasgo entre pedaços). 240 chars ≈ 15s de áudio por vez.
    var tier = isOnlineRapida(vozId)
      ? { primeiro: 240, resto: 900, prefetch: 4 } : tierAparelho();
    while (resto.length > (pedacos.length ? tier.resto : tier.primeiro)) {
      var limite = pedacos.length ? tier.resto : tier.primeiro;
      var corte = -1;
      ['. ', '! ', '? ', '; ', ', '].forEach(function (sep) {
        var i = resto.lastIndexOf(sep, limite);
        if (i > corte) corte = i + sep.length - 1;
      });
      if (corte < 40) corte = resto.lastIndexOf(' ', limite);
      if (corte < 40) corte = limite;
      pedacos.push(resto.slice(0, corte + 1).trim());
      resto = resto.slice(corte + 1).trim();
    }
    if (resto) pedacos.push(resto);
    return pedacos.filter(Boolean);
  }
  function speakNeural(text, ch, gen) {
    var vozDaFrase = neuralVoiceId();
    var cap = state.capitulo;
    var fra = state.frase;
    var pedacos = splitNeuralText(text, vozDaFrase);
    if (!pedacos.length) { advanceChapterOrFinish(); return; }
    state.tocando = true;
    state.erro = state.erro || '';
    state.gerando = true;
    state.gerandoDesde = Date.now();
    var inicioPlay = Date.now(); // play -> primeiro som (medido)
    startGerandoTicker();
    emit();
    updateMediaSession();

    function prefetchProximo(indice) {
      // Só depois que o pedaço atual já foi pedido/tocando: a fila
      // do motor é serial e pré-gerar antes fazia a frase atual
      // esperar atrás da próxima (mudo por minutos).
      var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
      // Dois pedaços à frente: a fila serial gera enquanto o atual
      // toca, e a folga absorve variação de velocidade do motor.
      var alcance = isOnlineRapida(vozDaFrase) ? 4 : tierAparelho().prefetch;
      for (var d = 1; d <= alcance; d++) {
        if (indice + d < pedacos.length) {
          neuralBlob(cap, fra, indice + d, pedacos[indice + d], vozDaFrase)
            .catch(function () {});
        }
      }
      if (indice + alcance >= pedacos.length && fra + 1 < ch.frases.length) {
        var proxTexto = prepared.get(cap + ':' + (fra + 1)) ||
          normalize(ch.frases[fra + 1]);
        var proxPedacos = splitNeuralText(proxTexto, vozDaFrase);
        for (var p = 0; p < Math.min(alcance, proxPedacos.length); p++) {
          if (/[A-Za-zÀ-ÿ0-9]/.test(proxPedacos[p])) {
            neuralBlob(cap, fra + 1, p, proxPedacos[p], vozDaFrase)
              .catch(function () {});
          }
        }
      }
    }

    function tocarPedaco(indice) {
      if (gen !== generation || !state.tocando) return;
      state.gerando = true;
      if (!state.gerandoDesde) state.gerandoDesde = Date.now();
      emit();
      clearNeuralWatchdog();
      var motorDaFrase = motorKey(vozDaFrase);
      var temOutroMotor = vozesCatalogoBaixadas().some(function (id) {
        return motorKey(id) !== motorDaFrase;
      }) || !!findVoice(vozEscolhidaId());
      // Orçamento de silêncio curto: passou disso, outra voz
      // (Piper baixada ou navegador) assume na hora. Esperar
      // 75-130s mudo era o defeito relatado no POCO.
      var limiteWatchdog = motorDaFrase === 'online' ? 12000
        : warmNeuralMotors[motorDaFrase] ? 25000
        : (temOutroMotor ? 20000 : 45000);
      neuralWatchdog = setTimeout(function () {
        if (gen !== generation || !state.tocando) return;
        resetNeuralMotor(vozDaFrase, 'A voz demorou demais nesta frase.');
        neuralFallback(nomeVozCatalogo(vozDaFrase) +
          ' demorou demais para gerar o áudio neste aparelho.', vozDaFrase, true);
      }, limiteWatchdog);
      neuralBlob(cap, fra, indice, pedacos[indice], vozDaFrase)
        .then(function (blob) {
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
          if (!blob || !blob.size) {
            throw new Error('a voz gerou um áudio vazio');
          }
          state.gerando = false;
          state.gerandoDesde = 0;
          var audio = unlockNeuralAudio() || new Audio();
          neuralAudio = audio;
          if (neuralUrl) { try { URL.revokeObjectURL(neuralUrl); } catch (e) {} }
          neuralUrl = URL.createObjectURL(blob);
          audio.src = neuralUrl;
          audio.volume = sleepVolume();
          audio.onplaying = function () {
            if (gen !== generation) return;
            clearNeuralWatchdog();
            warmNeuralMotors[motorKey(vozDaFrase)] = true;
            if (indice === 0) {
              state.primeiroSomMs = Date.now() - inicioPlay;
              try {
                localStorage.setItem('audiolivros_primeiro_som',
                  JSON.stringify({ ms: state.primeiroSomMs, voz: vozDaFrase,
                    em: Date.now() }));
              } catch (e) {}
            }
            if (!speakingSince) speakingSince = Date.now();
            if (state.erro) { state.erro = ''; emit(); }
          };
          audio.onended = function () {
            if (gen !== generation) return;
            clearNeuralWatchdog();
            if (!state.tocando) return;
            if (indice + 1 < pedacos.length) { tocarPedaco(indice + 1); return; }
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
          var playPromise = audio.play();
          prefetchProximo(indice);
          if (playPromise && playPromise.catch) {
            return playPromise.catch(function (e) {
              if (gen !== generation || !state.tocando) return;
              autoplayBlocked = true;
              neuralFallback('O áudio de ' + nomeVozCatalogo(vozDaFrase) +
                ' foi recusado pelo navegador. Toque em tocar de novo.', '');
            });
          }
          return playPromise;
        })
        .catch(function (e) {
          if (gen !== generation || !state.tocando) return;
          if (/cancelada|reiniciado/i.test(String((e && e.message) || ''))) return;
          state.gerando = false;
          /* Mensagem humana: erro técnico cru (backend/blob) nunca
             vai para a tela do Samuel. */
          neuralFallback(nomeVozCatalogo(vozDaFrase) +
            ' não conseguiu narrar neste aparelho agora.',
            vozDaFrase, true);
        });
    }
    // Pacote do Colab guarda a frase inteira: se ela está em cache,
    // toca de uma vez, sem fatiar nem sintetizar.
    audioCacheLer(hashTexto(vozDaFrase + '|' + neuralSpeed().toFixed(2) +
      '|' + text)).then(function (inteira) {
      if (gen !== generation || !state.tocando) return;
      if (inteira && inteira.size) pedacos = [text];
      tocarPedaco(0);
    }).catch(function () { tocarPedaco(0); });
  }
  function neuralFallback(message, failedId, motorFailure) {
    clearNeuralWatchdog();
    if (failedId) failedNeuralVoices[failedId] = true;
    if (failedId && motorFailure) failedNeuralMotors[motorKey(failedId)] = true;
    cancelQueuedMotors();
    stopNeuralAudio();
    state.gerando = false;
    state.gerandoDesde = 0;
    neuralCache.clear();
    var baixadas = vozesCatalogoBaixadas();
    if (baixadas.length) {
      fallbackVoiceId = baixadas[0];
      var msg = message + ' Continuei com ' +
        nomeVozCatalogo(fallbackVoiceId) + ', que já está baixada.';
      state.erro = msg;
      if (onError) { try { onError(msg); } catch (e) {} }
      generation++;
      speakCurrent();
      return;
    }
    fallbackVoiceId = '';
    if (!synth || !findVoice(vozEscolhidaId())) {
      failVoice(message + ' Não há outra voz utilizável aqui; ' +
        'a leitura pausou nesta frase. Baixe outra voz em Vozes e toque em tocar.');
      return;
    }
    var msgBrowser = message + ' Voltei para a voz do navegador.';
    state.erro = msgBrowser;
    if (onError) { try { onError(msgBrowser); } catch (e) {} }
    generation++;
    speakCurrent();
  }

  function speakCurrent() {
    var ch = currentChapter();
    if (!ch || state.frase >= ch.frases.length) {
      advanceChapterOrFinish();
      return;
    }
    if (!synth && !neuralVoiceId()) {
      advanceChapterOrFinish();
      return;
    }
    var s = settings();
    var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
    // Frase só de pontuação: pula em laço (recursão estourava a
    // pilha com milhares de fragmentos seguidos).
    var text = '';
    while (state.frase < ch.frases.length) {
      var key = state.capitulo + ':' + state.frase;
      text = prepared.get(key) || normalize(ch.frases[state.frase]);
      if (text && /[A-Za-zÀ-ÿ0-9]/.test(text)) break;
      state.frase++;
    }
    if (state.frase >= ch.frases.length) { advanceChapterOrFinish(); return; }
    if (fallbackTemporario && warmNeuralMotors.kokoro) {
      fallbackTemporario = false;
      fallbackVoiceId = '';
      state.erro = '';
    }
    prepararFallbackDownload();
    var gen = ++generation;
    if (neuralVoiceId()) { speakNeural(text, ch, gen); return; }
    var voice = findVoice(vozEscolhidaId());
    if (!voice) { failVoice(noVoiceMessage()); return; }
    var utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = clamp(state.velocidade * (Number(s.ritmoVoz) || 1), 0.5, 3);
    utterance.pitch = clamp(Number(s.tomVoz) || 1, 0, 2);
    utterance.volume = sleepVolume();
    var startedAt = Date.now();
    utterance.onend = function () {
      if (gen !== generation || !state.tocando) return;
      consecutiveErrors = 0;
      // Freio: voz que "termina" frase longa em <300ms repetido não
      // está narrando (cancel/speak do Chrome Android faz isso) —
      // sem freio, o livro inteiro passa em segundos saturando a UI.
      if (Date.now() - startedAt < 300 && text.length > 40) {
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
      // Freio: erro seguido não pode "ouvir" o livro inteiro em segundos.
      consecutiveErrors++;
      if (consecutiveErrors >= 3) {
        failVoice('A voz falhou várias vezes seguidas e a narração parou. ' +
          'Confira a voz escolhida em Vozes e tente de novo.');
        return;
      }
      state.frase++;
      saveProgress();
      var genAtError = generation;
      setTimeout(function () {
        if (genAtError !== generation || !state.tocando) return;
        if (state.frase >= ch.frases.length) advanceChapterOrFinish();
        else speakCurrent();
      }, 400);
    };
    state.tocando = true;
    state.erro = '';
    if (!speakingSince) speakingSince = Date.now();
    emit();
    updateMediaSession();
    synth.speak(utterance);
  }

  function failVoice(message) {
    pauseInternal();
    state.erro = message || 'A voz não conseguiu narrar.';
    saveProgress();
    emit();
    if (onError) { try { onError(state.erro); } catch (e) {} }
  }

  function advanceChapterOrFinish() {
    if (state.sonoFimCapitulo) {
      state.sonoFimCapitulo = false;
      // Fica no começo do próximo capítulo, pausado.
      if (state.capitulo + 1 < chapters.length) {
        state.capitulo++;
        state.frase = 0;
        syncChapterState();
        prepareAhead();
      }
      pauseInternal();
      saveProgress();
      emit();
      return;
    }
    if (state.capitulo + 1 < chapters.length) {
      state.capitulo++;
      state.frase = 0;
      syncChapterState();
      prepareAhead();
      saveProgress();
      emit();
      speakCurrent();
      return;
    }
    // Fim do livro.
    state.tocando = false;
    flushListeningSeconds();
    stopKeepAlive();
    saveProgress({ status: 'OUVIDO' });
    emit();
    updateMediaSession();
  }

  function pauseInternal() {
    generation++;
    cancelQueuedMotors();
    stopNeuralAudio();
    state.gerando = false;
    state.gerandoDesde = 0;
    if (synth) synth.cancel();
    state.tocando = false;
    flushListeningSeconds();
    stopKeepAlive();
    updateMediaSession();
  }

  function restartIfPlaying() {
    unlockNeuralAudio();
    cancelQueuedMotors();
    if (!state.tocando) { emit(); return; }
    var estavaGerando = state.gerando;
    var vozAnterior = neuralVoiceId();
    generation++;
    stopNeuralAudio();
    neuralCache.clear();
    // Não resetar o motor: a sessão quente vale mais que cancelar
    // a inferência em voo (o resultado é descartado pela geração).
    if (synth) synth.cancel();
    speakCurrent();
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

  var Player = {
    state: state,

    init: function (options) {
      onState = options && options.onState ? options.onState : null;
      onError = options && options.onError ? options.onError : null;
      bindMediaSessionHandlers();
      if (synth && synth.addEventListener) {
        synth.addEventListener('voiceschanged', function () { emit(); });
      }
      emit();
      return Player;
    },

    // play(book, capitulo?, frase?) — sem posição explícita, respeita
    // o ajuste retomarAoAbrir: ligado retoma de onde parou, desligado
    // começa do início. Capítulo/frase explícitos sempre vencem.
    play: function (bookToPlay, capitulo, frase) {
      if (!bookToPlay) return Promise.resolve(false);
      unlockNeuralAudio();
      aquecimentoSeq++; // fundo cede a fila para quem tocou em ouvir
      failedNeuralVoices = {};
      failedNeuralMotors = {};
      autoplayBlocked = false;
      fallbackVoiceId = '';
      fallbackTemporario = false;
      cancelQueuedMotors();
      neuralCache.clear();
      var token = ++playToken;
      var sameBook = book && book.id === bookToPlay.id && chapters.length;
      book = bookToPlay;
      var load = sameBook
        ? Promise.resolve(chapters)
        : A.DB.getChapters(book.id).then(function (list) {
            if (token !== playToken) return chapters; // outro play venceu
            chapters = list || [];
            prepared.clear();
            return chapters;
          });
      return load.then(function () {
        if (token !== playToken) return false; // play mais novo assumiu
        /* Voz neural baixada não espera a lista do navegador:
           Voices.ready() segurava o play até 2s à toa quando o
           aparelho não tinha voz pt do sistema. */
        prepararFallbackDownload();
        if (neuralVoiceId() || vozesCatalogoBaixadas().length) return null;
        return Voices.ready();
      }).then(function () {
        if (token !== playToken) return false;
        prepararFallbackDownload();
        var semDownload = catalogoSemDownload();
        if (semDownload && !neuralVoiceId()) throw new Error(semDownload);
        if (!neuralVoiceId() &&
            !findVoice(vozEscolhidaId())) {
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
          // Livro já ouvido e sem posição pedida: recomeça do início.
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
        if (synth) synth.cancel();
        startKeepAlive();
        saveProgress();
        speakCurrent();
        return true;
      });
    },

    toggle: function () {
      if (!book) return Promise.resolve(false);
      if (state.tocando) {
        Player.pause();
        return Promise.resolve(false);
      }
      // Retoma relendo a frase atual do começo (limite da Web Speech).
      unlockNeuralAudio();
      if (state.erro) {
        // Retomar tenta a voz escolhida de novo: falha transitória
        // do servidor não aposenta a voz online na sessão.
        failedNeuralVoices = {};
        failedNeuralMotors = {};
        fallbackVoiceId = '';
        fallbackTemporario = false;
        autoplayBlocked = false;
      }
      consecutiveErrors = 0;
      fastEnds = 0;
      state.erro = '';
      startKeepAlive();
      speakCurrent();
      return Promise.resolve(true);
    },

    pause: function () {
      playToken++; // cancela um play() ainda carregando
      pauseInternal();
      saveProgress();
      emit();
    },

    // Para de falar mantendo a posição salva (mini-player continua).
    stop: function () {
      playToken++;
      pauseInternal();
      saveProgress();
      emit();
    },

    seekSentence: function (i) {
      var ch = currentChapter();
      if (!ch) return;
      state.frase = clamp(Math.round(Number(i) || 0), 0, Math.max(0, ch.frases.length - 1));
      saveProgress();
      restartIfPlaying();
    },

    // Avança/volta segundos atravessando frases (e capítulos) por
    // estimativa de caracteres por segundo na velocidade atual.
    skip: function (segundos) {
      if (!chapters.length) return;
      var remaining = Math.abs(Number(segundos) || 0);
      var forward = segundos >= 0;
      var charsPerSec = CHARS_PER_SECOND * state.velocidade;
      var cap = state.capitulo;
      var fra = state.frase;
      while (remaining > 0) {
        var ch = chapters[cap];
        if (!ch) break;
        var sentence = ch.frases[fra] || '';
        var duration = Math.max(0.4, sentence.length / charsPerSec);
        if (duration > remaining) break;
        remaining -= duration;
        if (forward) {
          fra++;
          if (fra >= ch.frases.length) {
            if (cap + 1 >= chapters.length) { fra = ch.frases.length - 1; break; }
            cap++; fra = 0;
          }
        } else {
          fra--;
          if (fra < 0) {
            if (cap === 0) { fra = 0; break; }
            cap--;
            fra = Math.max(0, chapters[cap].frases.length - 1);
          }
        }
      }
      state.capitulo = cap;
      state.frase = fra;
      syncChapterState();
      prepareAhead();
      saveProgress();
      restartIfPlaying();
    },

    // Velocidade por livro: salva no livro e vale já na frase atual.
    setSpeed: function (v) {
      var nova = clamp(Number(v) || 1, 0.5, 3);
      if (nova === state.velocidade) return; // sem reiniciar a voz à toa
      state.velocidade = nova;
      saveProgress();
      restartIfPlaying();
    },

    // Troca a voz do livro atual. A interface já salvou a escolha
    // (livro + padrão); aqui só limpamos uma falha neural anterior
    // e, se estava narrando, a frase atual recomeça na voz nova.
    // Pausado continua pausado: selecionar não dá play sozinho.
    setVoice: function (id) {
      if (isExpressiveId(id)) id = 'kokoro:dora';
      if (book && id) book.vozId = id;
      unlockNeuralAudio();
      failedNeuralVoices = {};
      failedNeuralMotors = {};
      autoplayBlocked = false;
      fallbackVoiceId = '';
      fallbackTemporario = false;
      cancelQueuedMotors();
      // Troca de voz vale já: invalida síntese/áudio da voz antiga
      // (inclusive pré-gerada da próxima frase e a frase atual em
      // andamento), para a frase atual nascer de novo na voz nova.
      // Pausado continua pausado, mas sem áudio velho para retomar.
      // Troca de voz não mata os workers: sessão quente preservada,
      // resultado em voo descartado pela geração/cache limpo.
      generation++;
      stopNeuralAudio();
      if (synth) synth.cancel();
      neuralCache.clear();
      state.gerando = false;
      consecutiveErrors = 0;
      fastEnds = 0;
      state.erro = '';
      if (state.tocando) speakCurrent();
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
      var vozId = vozEscolhidaId();
      if (!vozCatalogoBaixada(vozId)) {
        var baixadas = vozesCatalogoBaixadas();
        if (!baixadas.length) return Promise.resolve(false);
        vozId = baixadas[0];
      }
      var seq = ++aquecimentoSeq;
      if (isOnlineRapida(vozId)) {
        // Sem motor para aquecer: pré-busca os primeiros pedaços em
        // paralelo para o cache (play vira só reproduzir arquivo).
        if (!livro || !A.DB) return Promise.resolve(true);
        return A.DB.getChapters(livro.id).then(function (lista) {
          if (seq !== aquecimentoSeq || state.tocando || !lista || !lista.length) return true;
          var livroAnterior = book; book = livro;
          state.velocidade = clamp(Number(livro.velocidade) ||
            Number(settings().velocidadePadrao) || 1, 0.5, 3);
          var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
          var cap = clamp(livro.capituloAtual || 0, 0, lista.length - 1);
          var fra = Math.max(0, livro.fraseAtual || 0), tarefas = [], chars = 0;
          while (cap < lista.length && tarefas.length < 12 && chars < 6000) {
            var frases = lista[cap].frases || [];
            while (fra < frases.length && tarefas.length < 12 && chars < 6000) {
              var texto = normalize(frases[fra]);
              if (texto && /[A-Za-zÀ-ÿ0-9]/.test(texto)) {
                splitNeuralText(texto, vozId).forEach(function (pedaco, i) {
                  if (tarefas.length < 12) {
                    tarefas.push(neuralBlob(cap, fra, i, pedaco, vozId).catch(function () {}));
                    chars += pedaco.length;
                  }
                });
              }
              fra++;
            }
            cap++; fra = 0;
          }
          return Promise.all(tarefas).then(function () {
            if (!state.tocando && book === livro) book = livroAnterior;
            return true;
          });
        }).catch(function () { return false; });
      }
      var motor = A.KokoroVoices && A.KokoroVoices.isKokoro(vozId)
        ? A.KokoroVoices : A.PiperVoices;
      if (!motor || !motor.ensureVoice) return Promise.resolve(false);
      return motor.ensureVoice(vozId).then(function () {
        warmNeuralMotors[motorKey(vozId)] = true;
        if (!livro || !A.DB || seq !== aquecimentoSeq || state.tocando) {
          return true;
        }
        return A.DB.getChapters(livro.id).then(function (lista) {
          if (seq !== aquecimentoSeq || state.tocando || !lista || !lista.length) {
            return true;
          }
          var livroAnterior = book;
          book = livro;
          state.velocidade = clamp(Number(livro.velocidade) ||
            Number(settings().velocidadePadrao) || 1, 0.5, 3);
          var normalize = A.Text ? A.Text.normalizeForSpeech
            : function (t) { return t; };
          var cap = clamp(livro.capituloAtual || 0, 0, lista.length - 1);
          var fra = Math.max(0, livro.fraseAtual || 0);
          var tarefas = [];
          var chars = 0;
          while (cap < lista.length && tarefas.length < 10 && chars < 1800) {
            var frases = lista[cap].frases || [];
            while (fra < frases.length && tarefas.length < 10 && chars < 1800) {
              var texto = normalize(frases[fra]);
              if (texto && /[A-Za-zÀ-ÿ0-9]/.test(texto)) {
                var pedacos = splitNeuralText(texto, vozId);
                for (var i = 0; i < pedacos.length &&
                     tarefas.length < 10 && chars < 1800; i++) {
                  tarefas.push({ cap: cap, fra: fra, pedaco: i,
                    texto: pedacos[i] });
                  chars += pedacos[i].length;
                }
              }
              fra++;
            }
            cap++; fra = 0;
          }
          var indice = 0;
          function passo() {
            if (seq !== aquecimentoSeq || state.tocando ||
                indice >= tarefas.length) {
              if (!state.tocando && book === livro) book = livroAnterior;
              return true;
            }
            var t = tarefas[indice++];
            return neuralBlob(t.cap, t.fra, t.pedaco, t.texto, vozId)
              .then(passo, function () {
                if (!state.tocando && book === livro) book = livroAnterior;
                return true; // fundo nunca quebra a tela
              });
          }
          return passo();
        });
      }).catch(function () { return false; });
    },
    cancelarPreGeracao: function () { preGeracaoCancelada = true; },
    preGerar: function (livro, escopo, onProgress) {
      preGeracaoCancelada = false;
      var vozId = neuralVoiceId() || vozEscolhidaId();
      if (!vozCatalogoBaixada(vozId)) {
        return Promise.reject(new Error(isOnlineRapida(vozId)
          ? 'Ligue o processamento rápido online em Vozes antes de pré-gerar.'
          : 'Baixe a voz escolhida em Vozes antes de pré-gerar o áudio.'));
      }
      var livroAnterior = book;
      return A.DB.getChapters(livro.id).then(function (lista) {
        var caps = (lista || []).map(function (c, i) { return { c: c, i: i }; });
        if (escopo === 'capitulo') {
          var atual = livro.capituloAtual || 0;
          caps = caps.filter(function (x) { return x.i === atual; });
        }
        var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
        var tarefas = [];
        caps.forEach(function (x) {
          (x.c.frases || []).forEach(function (frase, f) {
            var texto = normalize(frase);
            if (!texto || !/[A-Za-zÀ-ÿ0-9]/.test(texto)) return;
            splitNeuralText(texto, vozId).forEach(function (pedaco, p) {
              tarefas.push({ cap: x.i, fra: f, pedaco: p, texto: pedaco });
            });
          });
        });
        var totalChars = tarefas.reduce(function (s, t) { return s + t.texto.length; }, 0);
        var feitos = 0, indice = 0;
        book = livro; // chave do cache em memória usa o livro certo
        // Online processa em paralelo (4 por vez): capítulo inteiro
        // em segundos/minutos, não pedaço a pedaço. Local segue
        // serial, que é o ritmo do motor no aparelho.
        var vias = isOnlineRapida(vozId) ? 4 : 1;
        var preGeracaoErro = null;
        function via() {
          if (preGeracaoCancelada || preGeracaoErro || indice >= tarefas.length) {
            return Promise.resolve();
          }
          var t = tarefas[indice++];
          return neuralBlob(t.cap, t.fra, t.pedaco, t.texto, vozId)
            .then(function () {
              feitos += t.texto.length;
              if (onProgress) {
                try { onProgress(feitos, totalChars); } catch (e) {}
              }
              return via();
            }).catch(function (e) {
              // Primeira falha para todas as vias: nada de seguir
              // enviando o livro ao servidor em silêncio.
              if (!preGeracaoErro) preGeracaoErro = e;
            });
        }
        var todas = [];
        for (var v = 0; v < vias; v++) todas.push(via());
        return Promise.all(todas).then(function () {
          book = livroAnterior;
          if (preGeracaoErro) throw preGeracaoErro;
          return { cancelado: preGeracaoCancelada, feitos: feitos,
                   total: totalChars, pedacos: tarefas.length };
        });
      }).catch(function (e) { book = livroAnterior; throw e; });
    },
    /* ---- Pacote Colab: tarefas de texto e importação de áudio ----
       Exporta as frases já normalizadas (o mesmo texto que o player
       narra); o caderno gera MP3 por frase com a voz expressiva
       original e devolve zip com manifesto. Importar grava cada MP3
       no cache da frase inteira: selecionar a voz toca do cache,
       offline, sem síntese. */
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
        return { formato: 'audiolivros-colab-tarefas-v1',
          livro: livro.titulo || '', autor: livro.autor || '',
          vozId: vozId, velocidade: 1, tarefas: tarefas };
      });
    },
    importarPacoteColab: function (manifesto, lerArquivo, onProgress) {
      var itens = (manifesto && manifesto.itens) || [];
      var vozId = manifesto && manifesto.vozId;
      if (!vozId || !itens.length) {
        return Promise.reject(new Error('Pacote sem manifesto válido.'));
      }
      var velocidade = Number(manifesto.velocidade) || 1;
      var feitos = 0;
      function passo(i) {
        if (i >= itens.length) return Promise.resolve(feitos);
        var item = itens[i];
        return lerArquivo(item.arquivo).then(function (bytes) {
          if (bytes && bytes.length && item.texto) {
            var chave = hashTexto(vozId + '|' +
              velocidade.toFixed(2) + '|' + item.texto);
            audioCacheGravar(chave,
              new Blob([bytes], { type: 'audio/mpeg' }));
            feitos++;
          }
          if (onProgress) {
            try { onProgress(i + 1, itens.length); } catch (e) {}
          }
          return passo(i + 1);
        });
      }
      return passo(0).then(function () {
        return { importados: feitos, total: itens.length, vozId: vozId };
      });
    },
    espacoAudioCache: function () {
      if (!self.caches) return Promise.resolve({ itens: 0, bytes: 0 });
      return caches.open(AUDIO_CACHE).then(function (c) {
        return c.keys().then(function (keys) {
          return Promise.all(keys.map(function (k) {
            return c.match(k).then(function (r) { return r ? r.blob() : null; })
              .then(function (b) { return b ? b.size : 0; })
              .catch(function () { return 0; });
          })).then(function (tamanhos) {
            return { itens: keys.length,
              bytes: tamanhos.reduce(function (s, n) { return s + n; }, 0) };
          });
        });
      }).catch(function () { return { itens: 0, bytes: 0 }; });
    },
    limparAudioCache: function () {
      neuralCache.clear();
      if (!self.caches) return Promise.resolve(true);
      return caches.delete(AUDIO_CACHE).then(function () { return true; })
        .catch(function () { return false; });
    },

    // minutos > 0: timer; -1: fim do capítulo; null/0: desliga.
    setSleep: function (minutos) {
      // 0/null desliga de verdade, inclusive um timer anterior.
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
      emit();
    }
  };

  A.Player = Player;
  A.Voices = Voices;
})();
