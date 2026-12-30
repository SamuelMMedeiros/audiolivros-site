/*
 * Audiolivros — vozes neurais novas (Piper, pt-BR, no aparelho).
 *
 * Vozes abertas do rhasspy/piper-voices (revisão pinada), baixadas
 * SÓ quando a pessoa escolhe, guardadas no aparelho (OPFS) e
 * apagáveis a qualquer momento. A narração roda num Web Worker
 * (js/tts-worker.js): o texto do livro nunca sai do aparelho.
 *
 * Tamanhos conferidos em 22/12/2026 na revisão pinada: cada voz
 * (Cadu, Faber, Jeff e Edresson, todas medium, 22.050 Hz)
 * 63.221.984 bytes; o motor (ONNX Runtime + fonemizador eSpeak)
 * ~30 MB na primeira voz. Primeira voz ≈ 93 MB no total — a tela
 * avisa e pede confirmação antes de baixar (Wi-Fi recomendado).
 *
 * Licenças (créditos completos também na tela de Vozes): Cadu e
 * Jeff — dataset CC0; Faber — dataset CC0 sobre base Hi-Fi TTS
 * (leitora Cori Samuel, NVIDIA) CC BY 4.0; Edresson — corpus
 * TTS-Portuguese-Corpus CC BY 4.0; motor ONNX Runtime MIT;
 * fonemizador/eSpeak NG GPL-3.0-or-later. As vozes são modelos
 * treinados/adaptados a partir dessas bases. Nenhuma é clone.
 */
(function () {
  'use strict';

  var A = (window.Audiolivros = window.Audiolivros || {});
  var REVISAO = '97f2183611472245675bc257b5849a85ad0e853e';
  var HF = 'https://huggingface.co/rhasspy/piper-voices/resolve/' + REVISAO + '/';
  var REGISTRO_KEY = 'audiolivros_vozes_neurais';
  var MOTOR_MB = 30;

  var CATALOGO = [
    {
      id: 'piper:cadu',
      chave: 'cadu',
      nome: 'Cadu (neural)',
      descricao: 'Voz neural brasileira nova, roda no aparelho. ' +
        'Tende a ser bem clara — ouça a amostra e julgue.',
      caminho: 'pt/pt_BR/cadu/medium/pt_BR-cadu-medium',
      tamanhoBytes: 63221984,
      licenca: 'Dataset CC0',
      amostra: 'cadu'
    },
    {
      id: 'piper:faber',
      chave: 'faber',
      nome: 'Faber (neural)',
      descricao: 'Voz neural brasileira conhecida dos leitores abertos, ' +
        'roda no aparelho.',
      caminho: 'pt/pt_BR/faber/medium/pt_BR-faber-medium',
      tamanhoBytes: 63221984,
      licenca: 'Dataset CC0, base CC BY 4.0',
      amostra: 'faber'
    },
    {
      id: 'piper:jeff',
      chave: 'jeff',
      nome: 'Jeff Leve (neural)',
      descricao: 'Voz neural brasileira nova, tom de conversa, ' +
        'roda no aparelho.',
      caminho: 'pt/pt_BR/jeff/medium/pt_BR-jeff-medium',
      tamanhoBytes: 63221984,
      licenca: 'Dataset CC0',
      amostra: 'jeff'
    },
    {
      id: 'piper:edresson',
      chave: 'edresson',
      nome: 'Edresson Direto (neural)',
      descricao: 'Voz neural brasileira de tom direto, ' +
        'roda no aparelho.',
      caminho: 'pt/pt_BR/edresson/medium/pt_BR-edresson-medium',
      tamanhoBytes: 63221984,
      licenca: 'Corpus CC BY 4.0',
      amostra: 'edresson'
    }
  ];

  var worker = null;
  var workerSeq = 0;
  var pendentes = {};
  var vozCarregada = '';
  var geracaoMotor = 0;
  var geracaoFila = 0; // reset cancela fila antiga (prefetch/troca de voz)
  var baixando = {}; // chave -> AbortController

  function registro() {
    try { return JSON.parse(localStorage.getItem(REGISTRO_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function salvarRegistro(reg) {
    try { localStorage.setItem(REGISTRO_KEY, JSON.stringify(reg)); } catch (e) {}
  }
  function isDownloaded(id) {
    var reg = registro();
    return !!(reg[id] && reg[id].baixada);
  }
  function motorBaixado() {
    var reg = registro();
    return Object.keys(reg).some(function (k) { return reg[k] && reg[k].baixada; });
  }

  function opfsDir() {
    if (!navigator.storage || !navigator.storage.getDirectory) {
      return Promise.reject(new Error(
        'Este navegador não guarda arquivos grandes de voz (OPFS). ' +
        'Use o Chrome/Edge atualizados para as vozes neurais.'));
    }
    return navigator.storage.getDirectory().then(function (root) {
      return root.getDirectoryHandle('audiolivros-vozes', { create: true });
    });
  }
  function opfsFile(chave, ext) {
    return opfsDir().then(function (dir) {
      return dir.getFileHandle(chave + ext);
    }).then(function (handle) { return handle.getFile(); });
  }

  // Confere o registro contra o OPFS (o navegador pode despejar
  // arquivos sob pressão de espaço): voz sumida volta a "baixar".
  function refresh() {
    var reg = registro();
    var chaves = CATALOGO.filter(function (v) { return reg[v.id] && reg[v.id].baixada; });
    return Promise.all(chaves.map(function (v) {
      return opfsFile(v.chave, '.onnx').then(function (f) {
        if (!f || f.size !== v.tamanhoBytes) delete reg[v.id];
      }).catch(function () { delete reg[v.id]; });
    })).then(function () {
      salvarRegistro(reg);
      return CATALOGO.map(function (v) { return info(v); });
    });
  }

  function info(v) {
    return {
      id: v.id,
      nome: v.nome,
      descricao: v.descricao,
      idioma: 'pt-BR',
      tipo: 'neural',
      local: true,
      online: false,
      disponivel: true,
      baixada: isDownloaded(v.id),
      tamanhoMB: Math.round(v.tamanhoBytes / 1000000),
      primeiraVezMB: Math.round(v.tamanhoBytes / 1000000) + (motorBaixado() ? 0 : MOTOR_MB),
      licenca: v.licenca,
      amostra: v.amostra
    };
  }
  function list() { return CATALOGO.map(info); }
  function byId(id) {
    return CATALOGO.filter(function (v) { return v.id === id; })[0] || null;
  }
  function isNeural(id) { return !!byId(id); }

  function baixarArquivo(url, esperado, signal, onProgress) {
    return fetch(url, { signal: signal }).catch(function (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new Error('Não consegui baixar a voz agora. Confira a internet ' +
        '(prefira o Wi-Fi) e toque em baixar de novo.');
    }).then(function (res) {
      if (!res.ok || !res.body) {
        throw new Error('O download da voz falhou (' + res.status + '). Tente de novo no Wi-Fi.');
      }
      var reader = res.body.getReader();
      var chunks = [];
      var recebido = 0;
      function passo() {
        return reader.read().then(function (r) {
          if (r.done) return new Blob(chunks);
          chunks.push(r.value);
          recebido += r.value.length;
          var teto = esperado > 0 ? esperado : 1024 * 1024;
          if (recebido > teto) {
            throw new Error('O arquivo da voz veio maior que o esperado. Download interrompido.');
          }
          if (onProgress) onProgress(recebido, esperado);
          return passo();
        });
      }
      return passo().catch(function (e) {
        if (e && (e.name === 'AbortError' || /maior que o esperado/.test(e.message || ''))) throw e;
        throw new Error('O download da voz foi interrompido. Confira a internet ' +
          '(prefira o Wi-Fi) e toque em baixar de novo.');
      });
    });
  }

  // Baixa voz + configuração com progresso e cancelamento. Só grava
  // no OPFS depois de conferir o tamanho exato do modelo.
  function download(id, onProgress) {
    var v = byId(id);
    if (!v) return Promise.reject(new Error('Voz desconhecida.'));
    if (baixando[v.chave]) return Promise.reject(new Error('Essa voz já está baixando.'));
    var controller = new AbortController();
    baixando[v.chave] = controller;
    var signal = controller.signal;
    var motorUrls = [
      'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.min.js',
      'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.wasm',
      'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.mjs',
      'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.js',
      'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm',
      'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data'
    ];
    // Baixa também o motor (cache imutável do jsDelivr) para a voz
    // funcionar sem internet já no primeiro uso.
    var baixarMotor = Promise.all(motorUrls.map(function (u) {
      return fetch(u, { signal: signal }).then(function (r) {
        if (!r.ok) throw new Error('motor');
        return r.arrayBuffer();
      }).catch(function (e) {
        if (e && e.name === 'AbortError') throw e;
        throw new Error('Não consegui baixar o motor da voz agora. Confira a internet (prefira o Wi-Fi) e toque em baixar de novo.');
      });
    }));
    return Promise.all([
      baixarArquivo(HF + v.caminho + '.onnx', v.tamanhoBytes, signal, onProgress),
      baixarArquivo(HF + v.caminho + '.onnx.json', 0, signal, null)
        .then(function (b) { return b.text(); }),
      baixarMotor
    ]).catch(function (e) { controller.abort(); throw e; }).then(function (parts) {
      var modelo = parts[0];
      var configTexto = parts[1];
      if (modelo.size !== v.tamanhoBytes) {
        throw new Error('O arquivo da voz veio incompleto. Tente baixar de novo no Wi-Fi.');
      }
      JSON.parse(configTexto); // configuração inválida não entra
      if (signal.aborted) throw new Error('Download cancelado.');
      return opfsDir().then(function (dir) {
        function gravar(nome, blob) {
          return dir.getFileHandle(nome, { create: true }).then(function (h) {
            return h.createWritable();
          }).then(function (w) {
            return w.write(blob).then(function () { return w.close(); });
          });
        }
        return gravar(v.chave + '.onnx', modelo)
          .then(function () { return gravar(v.chave + '.json', new Blob([configTexto])); });
      });
    }).then(function () {
      var reg = registro();
      reg[v.id] = { baixada: true, em: Date.now() };
      salvarRegistro(reg);
      delete baixando[v.chave];
      return info(v);
    }).catch(function (e) {
      delete baixando[v.chave];
      if (e && e.name === 'AbortError') throw new Error('Download cancelado.');
      throw e;
    });
  }

  function cancelDownload(id) {
    var v = byId(id);
    if (v && baixando[v.chave]) baixando[v.chave].abort();
  }

  function remove(id) {
    var v = byId(id);
    if (!v) return Promise.resolve(false);
    cancelDownload(id);
    var reg = registro();
    delete reg[v.id];
    salvarRegistro(reg);
    if (vozCarregada === v.id) {
      vozCarregada = '';
      if (worker) chamarWorker({ type: 'release' }).catch(function () {});
    }
    return opfsDir().then(function (dir) {
      return Promise.all([
        dir.removeEntry(v.chave + '.onnx').catch(function () {}),
        dir.removeEntry(v.chave + '.json').catch(function () {})
      ]);
    }).then(function () { return true; }).catch(function () { return true; });
  }

  /* ---------------- worker ---------------- */

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker('js/tts-worker.js?v=16');
    worker.onmessage = function (event) {
      var msg = event.data || {};
      var p = pendentes[msg.id];
      if (!p) return;
      delete pendentes[msg.id];
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(msg.error || 'A voz neural falhou.'));
    };
    worker.onerror = function () {
      Object.keys(pendentes).forEach(function (k) {
        clearTimeout(pendentes[k].timer);
        pendentes[k].reject(new Error('O motor da voz neural parou.'));
        delete pendentes[k];
      });
      try { worker.terminate(); } catch (e) {}
      worker = null;
      vozCarregada = '';
    };
    return worker;
  }

  function chamarWorker(msg, transfer, timeoutMs) {
    ensureWorker();
    var id = ++workerSeq;
    msg.id = id;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        // Worker travado não pode segurar a fila: encerra e o
        // próximo uso cria outro do zero.
        Object.keys(pendentes).forEach(function (k) {
          clearTimeout(pendentes[k].timer);
          if (k !== String(id)) {
            pendentes[k].reject(new Error('O motor da voz neural foi reiniciado.'));
          }
          delete pendentes[k];
        });
        if (worker) { try { worker.terminate(); } catch (e) {} }
        worker = null;
        vozCarregada = '';
        reject(new Error('A voz neural demorou demais nesta frase.'));
      }, timeoutMs || 120000);
      pendentes[id] = { resolve: resolve, reject: reject, timer: timer };
      worker.postMessage(msg, transfer || []);
    });
  }

  /* Destrava o motor: encerra o worker, rejeita pendentes e cancela
     sínteses ainda na fila (prefetch da voz/frase antiga). */
  function reset(motivo) {
    geracaoMotor++;
    vozCarregada = '';
    Object.keys(pendentes).forEach(function (k) {
      clearTimeout(pendentes[k].timer);
      pendentes[k].reject(new Error(motivo || 'O motor da voz neural foi reiniciado.'));
      delete pendentes[k];
    });
    if (worker) { try { worker.terminate(); } catch (e) {} }
    worker = null;
  }

  function ensureVoice(id) {
    var v = byId(id);
    if (!v) return Promise.reject(new Error('Voz neural desconhecida.'));
    if (!isDownloaded(id)) {
      return Promise.reject(new Error('Baixe a voz ' + v.nome + ' antes de usar.'));
    }
    if (vozCarregada === id) return Promise.resolve(v);
    return Promise.all([
      opfsFile(v.chave, '.onnx').then(function (f) { return f.arrayBuffer(); }),
      opfsFile(v.chave, '.json').then(function (f) { return f.text(); })
    ]).then(function (parts) {
      var config = JSON.parse(parts[1]);
      return chamarWorker(
        { type: 'init', model: parts[0], config: config },
        [parts[0]], 60000);
    }).then(function () {
      vozCarregada = id;
      return v;
    });
  }

  function pcmParaWav(pcm, sampleRate) {
    var buffer = new ArrayBuffer(44 + pcm.length * 2);
    var view = new DataView(buffer);
    function texto(offset, s) {
      for (var i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
    }
    texto(0, 'RIFF');
    view.setUint32(4, buffer.byteLength - 8, true);
    texto(8, 'WAVE');
    texto(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    texto(36, 'data');
    view.setUint32(40, pcm.length * 2, true);
    var offset = 44;
    for (var i = 0; i < pcm.length; i++, offset += 2) {
      var valor = Math.max(-1, Math.min(1, pcm[i]));
      view.setInt16(offset, valor < 0 ? valor * 32768 : valor * 32767, true);
    }
    return new Blob([buffer], { type: 'audio/wav' });
  }

  // Gera o áudio de uma frase. Resolve com Blob WAV pronto para tocar.
  var filaSintese = Promise.resolve();
  function synthesize(id, text, speed) {
    // Serializa troca de voz + síntese: amostra e narração nunca
    // falam com a voz errada por corrida.
    var geracao = geracaoMotor;
    var fila = geracaoFila;
    var resultado = filaSintese.then(function () {
      if (geracao !== geracaoMotor || fila !== geracaoFila) throw new Error('Síntese cancelada.');
      return synthesizeInterno(id, text, speed);
    });
    filaSintese = resultado.catch(function () {});
    return resultado;
  }
  function synthesizeInterno(id, text, speed, tentouDeNovo) {
    return ensureVoice(id).then(function () {
      return chamarWorker(
        { type: 'speak', text: String(text || ''), speed: speed || 1 },
        [], 45000);
    }).catch(function (e) {
      if (tentouDeNovo || /cancelada|reiniciado|Baixe|demorou/i.test(
          String((e && e.message) || ''))) throw e;
      reset('O motor da voz foi reiniciado para tentar de novo.');
      return synthesizeInterno(id, text, speed, true);
    }).then(function (msg) {
      var pcm = new Float32Array(msg.pcm);
      if (!pcm.length) throw new Error('A voz neural não gerou som nesta frase.');
      return pcmParaWav(pcm, msg.sampleRate || 22050);
    });
  }

  A.PiperVoices = {
    list: list,
    refresh: refresh,
    isNeural: isNeural,
    isDownloaded: isDownloaded,
    download: download,
    cancelDownload: cancelDownload,
    remove: remove,
    synthesize: synthesize,
    ensureVoice: ensureVoice,
    isWarm: function (id) { return vozCarregada === id; },
    reset: reset,
    cancelQueued: function () { geracaoFila++; }
  };
})();
