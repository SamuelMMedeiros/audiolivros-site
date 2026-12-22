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
    // Vozes pt do navegador + futuras honestas (indisponíveis, com motivo).
    list: function () {
      var pt = browserVoices().filter(isPortuguese);
      var usable = pt.filter(voiceUsable);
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
              ? 'Local — usa "' + escolhida.name + '"; o texto não sai do aparelho.'
              : 'Online — usa "' + escolhida.name + '"; o texto narrado pode ir ' +
                'ao fornecedor da voz (permitido por você).')
          : noVoiceMessage()
      }];
      pt.forEach(function (v) {
        var local = v.localService === true;
        list.push({
          id: v.voiceURI || v.name,
          nome: v.name,
          idioma: v.lang,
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
      list.push({
        id: VOICE_CREATED_ID,
        nome: 'Voz criada (VoiceStudio)',
        idioma: 'pt-BR',
        padrao: false,
        disponivel: false,
        tipo: 'futura',
        motivo: 'Disponível quando houver um computador para criar a voz no VoiceStudio.'
      });
      list.push({
        id: VOICE_CLONED_ID,
        nome: 'Minha voz (clonada)',
        idioma: 'pt-BR',
        padrao: false,
        disponivel: false,
        tipo: 'futura',
        motivo: 'Futuro, e só com o seu consentimento explícito.'
      });
      return list;
    },

    // As vozes do navegador carregam de forma assíncrona; ready() espera.
    ready: function () {
      if (!synth) return Promise.resolve(Voices.list());
      if (browserVoices().length) return Promise.resolve(Voices.list());
      return new Promise(function (resolve) {
        var done = false;
        var finish = function () {
          if (!done) { done = true; resolve(Voices.list()); }
        };
        synth.addEventListener('voiceschanged', finish, { once: true });
        setTimeout(finish, 2000);
      });
    },

    // Prévia nunca mata a narração em silêncio: se um livro está
    // tocando, ele pausa de verdade (estado refletido na interface).
    preview: function (id) {
      if (!synth) return false;
      if (id === VOICE_CREATED_ID || id === VOICE_CLONED_ID) return false;
      var s = settings();
      var wanted = id || s.vozPadrao;
      if (wanted && wanted !== VOICE_DEFAULT_ID) {
        var exact = browserVoices().filter(function (v) {
          return v.voiceURI === wanted || v.name === wanted;
        })[0];
        if (exact && !voiceUsable(exact)) return false; // online sem consentimento
      }
      var voice = findVoice(wanted);
      if (!voice) return false;
      if (state.tocando) pauseInternal(), saveProgress(), emit();
      var utterance = new SpeechSynthesisUtterance(SAMPLE_TEXT);
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = clamp(Number(s.ritmoVoz) || 1, 0.5, 2);
      utterance.pitch = clamp(Number(s.tomVoz) || 1, 0, 2);
      synth.cancel();
      synth.speak(utterance);
      return true;
    },
    noVoiceMessage: noVoiceMessage,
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
    gerando: false           // no site não há geração de áudio (ver topo)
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
  var unsavedSeconds = 0;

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
    for (var c = state.capitulo; c <= Math.min(chapters.length - 1, state.capitulo + ahead); c++) {
      var ch = chapters[c];
      if (!ch) continue;
      for (var f = 0; f < ch.frases.length; f++) {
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

  function speakCurrent() {
    var ch = currentChapter();
    if (!synth || !ch || state.frase >= ch.frases.length) {
      advanceChapterOrFinish();
      return;
    }
    var gen = ++generation;
    var s = settings();
    var key = state.capitulo + ':' + state.frase;
    var normalize = A.Text ? A.Text.normalizeForSpeech : function (t) { return t; };
    var text = prepared.get(key) || normalize(ch.frases[state.frase]);
    if (!text || !/[A-Za-zÀ-ÿ0-9]/.test(text)) {
      // Frase só de pontuação: pula sem falar.
      state.frase++;
      speakCurrent();
      return;
    }
    var voice = findVoice((book && book.vozId) || s.vozPadrao);
    if (!voice) { failVoice(noVoiceMessage()); return; }
    var utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = clamp(state.velocidade * (Number(s.ritmoVoz) || 1), 0.5, 3);
    utterance.pitch = clamp(Number(s.tomVoz) || 1, 0, 2);
    utterance.volume = sleepVolume();
    utterance.onend = function () {
      if (gen !== generation || !state.tocando) return;
      consecutiveErrors = 0;
      state.frase++;
      saveProgress();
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
    if (synth) synth.cancel();
    state.tocando = false;
    flushListeningSeconds();
    stopKeepAlive();
    updateMediaSession();
  }

  function restartIfPlaying() {
    if (!state.tocando) { emit(); return; }
    generation++;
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
      if (!synth) {
        return Promise.reject(new Error(
          'Este navegador não tem voz (Web Speech). Tente no Chrome/Edge atualizados.'));
      }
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
        return Voices.ready();
      }).then(function () {
        if (token !== playToken) return false;
        if (!findVoice((book && book.vozId) || settings().vozPadrao)) {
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
        state.erro = '';
        synth.cancel();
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
      consecutiveErrors = 0;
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
      state.velocidade = clamp(Number(v) || 1, 0.5, 3);
      saveProgress();
      restartIfPlaying();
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
