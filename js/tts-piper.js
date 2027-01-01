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
  var ensurePromise = null;
  var ensureChave = '';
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
      return Promise.all([
        opfsFile(v.chave, '.onnx'),
        opfsFile(v.chave, '.json')
      ]).then(function (arquivos) {
        if (!arquivos[0] || arquivos[0].size !== v.tamanhoBytes ||
            !arquivos[1] || !arquivos[1].size) delete reg[v.id];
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

  function validarConfig(texto) {
    var config = JSON.parse(texto);
    if (!config || !config.audio || !config.audio.sample_rate ||
        !config.phoneme_id_map ||
        typeof config.phoneme_id_map !== 'object') {
      throw new Error('A configuração da voz veio inválida. Tente baixar de novo no Wi-Fi.');
    }
    return config;
  }

  /* Baixa voz + configuração + motor com progresso e cancelamento.
     O modelo (63 MB) vai em FLUXO direto para o OPFS: segurar o
     arquivo inteiro na memória (chunks + Blob) derrubava a aba no
     celular. Registro só depois de conferir tamanho exato e JSON;
     falha apaga o parcial, sem fingir download. */
  function download(id, onProgress) {
    var v = byId(id);
    if (!v) return Promise.reject(new Error('Voz desconhecida.'));
    if (baixando[v.chave]) return Promise.reject(new Error('Essa voz já está baixando.'));
    if (window.AudiolivrosPWA) AudiolivrosPWA.persistir();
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
    var totalBytes = v.tamanhoBytes + MOTOR_MB * 1000000;
    var bytesMotor = 0, bytesModelo = 0;
    function progresso() {
      if (onProgress) {
        onProgress(Math.min(totalBytes, bytesModelo + bytesMotor), totalBytes);
      }
    }
    var baixarMotor = Promise.all(motorUrls.map(function (u) {
      return fetch(u, { signal: signal }).then(function (r) {
        if (!r.ok) throw new Error('motor');
        var copiaMotor = r.clone();
        var guardarMotor = window.caches
          ? caches.open('audiolivros-motor-v2')
              .then(function (c) { return c.put(u, copiaMotor); })
              .catch(function () {})
          : Promise.resolve();
        return Promise.all([r.arrayBuffer(), guardarMotor])
          .then(function (parts) {
            bytesMotor += parts[0].byteLength; progresso(); return null;
          });
      }).catch(function (e) {
        if (e && e.name === 'AbortError') throw e;
        throw new Error('Não consegui baixar o motor da voz agora. Confira a internet (prefira o Wi-Fi) e toque em baixar de novo.');
      });
    }));
    function baixarModeloParaOpfs() {
      return opfsDir().then(function (dir) {
        return dir.getFileHandle(v.chave + '.onnx', { create: true })
          .then(function (h) { return h.createWritable(); })
          .then(function (w) {
            return fetch(HF + v.caminho + '.onnx', { signal: signal })
              .then(function (res) {
                if (!res.ok || !res.body) {
                  throw new Error('O download da voz falhou (' + res.status +
                    '). Tente de novo no Wi-Fi.');
                }
                var reader = res.body.getReader();
                function passo() {
                  return reader.read().then(function (r) {
                    if (r.done) return bytesModelo;
                    bytesModelo += r.value.length;
                    if (bytesModelo > v.tamanhoBytes) {
                      throw new Error('O arquivo da voz veio maior que o esperado. Download interrompido.');
                    }
                    progresso();
                    return w.write(r.value).then(passo);
                  });
                }
                return passo();
              })
              .then(function (recebido) {
                return w.close().then(function () { return recebido; });
              })
              .catch(function (e) {
                return w.abort().catch(function () {}).then(function () {
                  return dir.removeEntry(v.chave + '.onnx').catch(function () {});
                }).then(function () { throw e; });
              });
          });
      });
    }
    return conferirQuota(totalBytes).then(function () {
      return Promise.all([
        baixarModeloParaOpfs(),
        baixarArquivo(HF + v.caminho + '.onnx.json', 0, signal, null)
          .then(function (b) { return b.text(); }),
        baixarMotor
      ]);
    }).catch(function (e) { controller.abort(); throw e; })
    .then(function (parts) {
      if (parts[0] !== v.tamanhoBytes) {
        throw new Error('O arquivo da voz veio incompleto. Tente baixar de novo no Wi-Fi.');
      }
      validarConfig(parts[1]);
      if (signal.aborted) throw new Error('Download cancelado.');
      return opfsDir().then(function (dir) {
        return dir.getFileHandle(v.chave + '.json', { create: true })
          .then(function (h) { return h.createWritable(); })
          .then(function (w) {
            return w.write(new Blob([parts[1]]))
              .then(function () { return w.close(); });
          });
      });
    }).then(function () {
      var reg = registro();
      reg[v.id] = { baixada: true, em: Date.now() };
      salvarRegistro(reg);
      delete baixando[v.chave];
      if (onProgress) onProgress(totalBytes, totalBytes);
      return info(v);
    }).catch(function (e) {
      delete baixando[v.chave];
      /* Parcial não fica fingindo voz: apaga modelo/config. */
      opfsDir().then(function (dir) {
        return Promise.all([
          dir.removeEntry(v.chave + '.onnx').catch(function () {}),
          dir.removeEntry(v.chave + '.json').catch(function () {})
        ]);
      }).catch(function () {});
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
    cancelarFila({ vozDiferenteDe: '__nenhuma__' });
    var liberar = Promise.resolve();
    if (vozCarregada === v.id) {
      vozCarregada = '';
      ensurePromise = null; ensureChave = '';
      if (worker) {
        liberar = chamarWorker({ type: 'release' }, [], 5000)
          .catch(function () {});
      }
    }
    return liberar.then(function () { return opfsDir(); }).then(function (dir) {
      return Promise.all([v.chave + '.onnx', v.chave + '.json'].map(function (n) {
        return dir.removeEntry(n).then(function () { return true; })
          .catch(function () {
            return dir.getFileHandle(n).then(function () { return false; })
              .catch(function () { return true; });
          });
      }));
    }).then(function (resultados) {
      var ok = resultados.every(Boolean);
      if (ok) {
        var reg = registro();
        delete reg[v.id];
        salvarRegistro(reg);
      }
      return ok;
    }).catch(function () { return false; });
  }

  /* ---------------- worker ---------------- */

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker('js/tts-worker.js?v=22');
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
    ensurePromise = null; ensureChave = '';
    cancelarFila({});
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
    if (ensurePromise && ensureChave === id) return ensurePromise;
    var anterior = ensurePromise || Promise.resolve();
    ensureChave = id;
    ensurePromise = anterior.catch(function () {}).then(function () {
      if (vozCarregada === id) return v;
      return Promise.all([
        opfsFile(v.chave, '.onnx').then(function (f) { return f.arrayBuffer(); }),
        opfsFile(v.chave, '.json').then(function (f) { return f.text(); })
      ]).then(function (parts) {
        var config = validarConfig(parts[1]);
        return chamarWorker(
          { type: 'init', model: parts[0], config: config },
          [parts[0]], 90000);
      }).then(function () {
        vozCarregada = id;
        return v;
      });
    }).then(function (r) {
      if (ensureChave === id) { ensurePromise = null; ensureChave = ''; }
      return r;
    }, function (e) {
      if (ensureChave === id) { ensurePromise = null; ensureChave = ''; }
      throw e;
    });
    return ensurePromise;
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


  /* Fila com prioridade e cancelamento de verdade: o pedaço atual
     (prioridade 2) fura pré-busca (1) e aquecimento/pré-gerar (0);
     cancelar remove da fila sem matar o worker nem a síntese em
     voo (que termina, entra no cache e mantém o motor quente). */
  var filaItens = [];
  var filaExecutando = false;
  var filaSeq = 0;
  function enfileirarSintese(id, text, speed, opcoes, interno) {
    return new Promise(function (resolve, reject) {
      filaItens.push({ id: id, text: text, speed: speed,
        prioridade: (opcoes && opcoes.prioridade) || 0,
        origem: (opcoes && opcoes.origem) || 'play',
        geracao: geracaoMotor, seq: ++filaSeq,
        resolve: resolve, reject: reject, interno: interno });
      filaItens.sort(function (a, b) {
        return b.prioridade - a.prioridade || a.seq - b.seq;
      });
      processarFila();
    });
  }
  function processarFila() {
    if (filaExecutando) return;
    var item = filaItens.shift();
    if (!item) return;
    if (item.geracao !== geracaoMotor) {
      item.reject(new Error('Síntese cancelada.'));
      processarFila();
      return;
    }
    filaExecutando = true;
    item.interno(item.id, item.text, item.speed)
      .then(item.resolve, item.reject)
      .then(function () { filaExecutando = false; processarFila(); });
  }
  function cancelarFila(filtro) {
    filtro = filtro || {};
    filaItens = filaItens.filter(function (item) {
      var casaOrigem = !filtro.origens ||
        filtro.origens.indexOf(item.origem) >= 0;
      var casaVoz = !filtro.vozDiferenteDe || item.id !== filtro.vozDiferenteDe;
      var casaPrioridade = filtro.maxPrioridade == null ||
        item.prioridade <= filtro.maxPrioridade;
      if (casaOrigem && casaVoz && casaPrioridade) {
        item.reject(new Error('Síntese cancelada.'));
        return false;
      }
      return true;
    });
  }
  function conferirQuota(bytesNecessarios) {
    if (!navigator.storage || !navigator.storage.estimate) {
      return Promise.resolve();
    }
    return navigator.storage.estimate().then(function (est) {
      if (est && est.quota && est.usage != null &&
          est.quota - est.usage < bytesNecessarios * 1.05) {
        throw new Error('Não há espaço livre suficiente neste aparelho ' +
          'para baixar a voz (precisa de cerca de ' +
          Math.round(bytesNecessarios / 1000000) +
          ' MB). Libere espaço e toque em baixar de novo.');
      }
    }).catch(function (e) {
      if (e && /espaço livre/.test(e.message || '')) throw e;
    });
  }

  function synthesize(id, text, speed, opcoes) {
    return enfileirarSintese(id, text, speed, opcoes, synthesizeInterno);
  }
  function synthesizeInterno(id, text, speed, tentouDeNovo) {
    return ensureVoice(id).then(function () {
      var timeout = Math.min(120000, 30000 + String(text || '').length * 180);
      return chamarWorker(
        { type: 'speak', text: String(text || ''), speed: speed || 1 },
        [], timeout);
    }).catch(function (e) {
      if (tentouDeNovo || /cancelada|reiniciado|Baixe|demorou|silêncio|inválido|sem som|fonemização/i.test(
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
    cancelQueued: cancelarFila,
    receitaId: function (id) { return String(id || '') + ':piper-medium'; }
  };
})();
