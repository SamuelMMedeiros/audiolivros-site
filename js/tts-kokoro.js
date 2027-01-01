/*
 * Audiolivros — vozes Kokoro pt-BR no aparelho (Dora e companhia).
 *
 * Um download só libera as cinco vozes do catálogo: o modelo
 * Kokoro-82M v1.0 ONNX quantizado (92,4 MB, Apache-2.0, revisão
 * pinada do onnx-community) + os três arquivos de estilo pt-BR
 * (pf_dora, pm_alex, pm_santa; 0,5 MB cada). Mistura Dora+Alex e
 * Dora Personalizada são médias ponderadas dos estilos, geradas
 * na hora pelo worker (js/tts-kokoro-worker.js).
 *
 * Tudo guardado no aparelho (OPFS) e apagável. A narração roda
 * local: o texto do livro nunca sai daqui. Dora Clara é a voz
 * padrão do Audiolivros; sem o download, o player pede para
 * baixar em vez de trocar de voz em silêncio.
 */
(function () {
  'use strict';

  var A = (window.Audiolivros = window.Audiolivros || {});
  var REVISAO = '1939ad2a8e416c0acfeecc08a694d14ef25f2231';
  var HF = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/' +
    REVISAO + '/';
  var REGISTRO_KEY = 'audiolivros_kokoro';
  var MODELO_BYTES = 92361116;
  var BIN_BYTES = 522240;
  var MOTOR_MB = 30; // ONNX Runtime + fonemizador, cache do jsDelivr

  var BINS_BASE = ['pf_dora', 'pm_alex', 'pm_santa'];
  /* Estilos extras (0,5 MB cada) dos perfis expressivos: misturados
     aos estilos pt-BR, criam timbres distintos que narram no mesmo
     motor já baixado. Qwen/Vox originais são modelos de bilhões de
     parâmetros (GBs) e não rodam no navegador do celular; estes
     perfis são a versão utilizável no aparelho, sem fingir que são
     o modelo grande. Quem já baixou o motor só busca estes arquivos
     pequenos na primeira vez que usa uma expressiva. */
  var BINS_EXTRAS = ['af_bella', 'af_nicole', 'am_michael', 'am_fenrir', 'am_onyx'];
  var BINS = BINS_BASE.concat(BINS_EXTRAS);
  var CATALOGO = [
    { id: 'kokoro:dora', nome: 'Dora Clara',
      receita: [{ bin: 'pf_dora', peso: 1 }] },
    { id: 'kokoro:alex', nome: 'Alex Narrador',
      receita: [{ bin: 'pm_alex', peso: 1 }] },
    { id: 'kokoro:contador', nome: 'Contador Grave',
      receita: [{ bin: 'pm_santa', peso: 1 }] },
    { id: 'kokoro:mistura', nome: 'Mistura Dora + Alex',
      receita: [{ bin: 'pf_dora', peso: 0.6 }, { bin: 'pm_alex', peso: 0.4 }] },
    { id: 'kokoro:dora-personalizada', nome: 'Dora Personalizada',
      receita: [{ bin: 'pf_dora', peso: 0.85 }, { bin: 'pm_alex', peso: 0.15 }] },
    /* Expressivas utilizáveis no aparelho (perfis do motor leve) */
    { id: 'qwen:sofia', nome: 'Sofia Expressiva', expressiva: true,
      receita: [{ bin: 'pf_dora', peso: 0.62 }, { bin: 'af_bella', peso: 0.38 }],
      velocidadePerfil: 0.97 },
    { id: 'qwen:nicolau', nome: 'Nicolau Calmo', expressiva: true,
      receita: [{ bin: 'pm_santa', peso: 0.62 }, { bin: 'am_michael', peso: 0.38 }],
      velocidadePerfil: 0.92 },
    { id: 'qwen:rafael', nome: 'Rafael Cinematográfico', expressiva: true,
      receita: [{ bin: 'pm_santa', peso: 0.55 }, { bin: 'am_onyx', peso: 0.45 }],
      velocidadePerfil: 0.9 },
    { id: 'vox:marina', nome: 'Marina Expressiva', expressiva: true,
      receita: [{ bin: 'pf_dora', peso: 0.55 }, { bin: 'af_nicole', peso: 0.45 }],
      velocidadePerfil: 0.96 },
    { id: 'vox:rafael', nome: 'Rafael Expressivo', expressiva: true,
      receita: [{ bin: 'pm_alex', peso: 0.5 }, { bin: 'am_fenrir', peso: 0.5 }],
      velocidadePerfil: 0.94 }
  ];
  var TOTAL_MB = Math.round((MODELO_BYTES + BIN_BYTES * BINS_BASE.length) / 1000000);

  var worker = null;
  var workerSeq = 0;
  var pendentes = {};
  var carregado = false;
  var binsCarregados = {};
  var geracaoMotor = 0;
  var ensurePromise = null;
  var ensureChave = '';
  var baixando = null; // AbortController do download compartilhado

  function registro() {
    try { return JSON.parse(localStorage.getItem(REGISTRO_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function salvarRegistro(reg) {
    try { localStorage.setItem(REGISTRO_KEY, JSON.stringify(reg)); } catch (e) {}
  }
  function isDownloaded() { return !!registro().baixado; }
  function byId(id) {
    return CATALOGO.filter(function (v) { return v.id === id; })[0] || null;
  }
  function isKokoro(id) { return !!byId(id); }
  function suportado() {
    return typeof Worker !== 'undefined' &&
      !!(navigator.storage && navigator.storage.getDirectory);
  }

  function opfsDir() {
    if (!navigator.storage || !navigator.storage.getDirectory) {
      return Promise.reject(new Error(
        'Este navegador não guarda arquivos grandes de voz (OPFS). ' +
        'Use o Chrome/Edge atualizados para a Dora e as vozes do catálogo.'));
    }
    return navigator.storage.getDirectory().then(function (root) {
      return root.getDirectoryHandle('audiolivros-vozes', { create: true });
    });
  }
  function opfsFile(nome) {
    return opfsDir().then(function (dir) {
      return dir.getFileHandle(nome);
    }).then(function (handle) { return handle.getFile(); });
  }

  /* Confere o registro contra o OPFS: arquivo sumido (limpeza do
     navegador) volta a pedir download, sem fingir que está aqui. */
  function refresh() {
    if (!isDownloaded()) return Promise.resolve(list());
    var esperado = [['kokoro-model.onnx', MODELO_BYTES]].concat(
      BINS_BASE.map(function (b) { return ['kokoro-' + b + '.bin', BIN_BYTES]; }));
    return Promise.all(esperado.map(function (par) {
      return opfsFile(par[0]).then(function (f) {
        return !!f && f.size === par[1];
      }).catch(function () { return false; });
    })).then(function (oks) {
      /* Só o modelo (92 MB) derruba o registro: bin faltando se
         repara sozinho no ensureVoice (0,5 MB), sem rebaixar tudo. */
      if (!oks[0]) {
        var reg = registro();
        delete reg.baixado;
        salvarRegistro(reg);
        carregado = false;
      }
      return list();
    });
  }

  function info(v) {
    var baixada = isDownloaded();
    return {
      id: v.id, nome: v.nome, idioma: 'pt-BR', tipo: 'neural',
      motor: 'kokoro', local: true, online: false, disponivel: suportado(),
      baixada: baixada, tamanhoMB: TOTAL_MB,
      primeiraVezMB: TOTAL_MB + MOTOR_MB, licenca: 'Kokoro Apache-2.0'
    };
  }
  function list() { return CATALOGO.map(info); }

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
          if (esperado > 0 && recebido > esperado) {
            throw new Error('O arquivo da voz veio maior que o esperado. Download interrompido.');
          }
          if (onProgress) onProgress(recebido, esperado);
          return passo();
        });
      }
      return passo();
    });
  }

  /* Baixa modelo + estilos + motor com progresso e cancelamento.
     Só grava no OPFS depois de conferir os tamanhos exatos. */
  function download(onProgress) {
    if (baixando) return Promise.reject(new Error('As vozes já estão baixando.'));
    if (isDownloaded()) return Promise.resolve(list());
    if (window.AudiolivrosPWA) AudiolivrosPWA.persistir();
    var controller = new AbortController();
    baixando = controller;
    var signal = controller.signal;
    var motorUrls = [
      'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort.min.js',
      'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.wasm',
      'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/ort-wasm-simd-threaded.mjs',
      'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.js',
      'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm',
      'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data'
    ];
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
          .then(function (parts) { var buf = parts[0];
          bytesMotor += buf.byteLength; progresso(0); return null;
        });
      }).catch(function (e) {
        if (e && e.name === 'AbortError') throw e;
        throw new Error('Não consegui baixar o motor da voz agora. Confira a internet (prefira o Wi-Fi) e toque em baixar de novo.');
      });
    }));
    var totalBytes = MODELO_BYTES + BIN_BYTES * BINS.length + MOTOR_MB * 1000000;
    var bytesMotor = 0;
    function progresso(recebidoModelo) {
      if (onProgress) onProgress(Math.min(totalBytes, recebidoModelo + bytesMotor), totalBytes);
    }
    /* O modelo (92 MB) vai direto para o OPFS em fluxo: segurar o
       arquivo inteiro na memória derruba a aba no celular. */
    function baixarModeloParaOpfs() {
      return opfsDir().then(function (dir) {
        return dir.getFileHandle('kokoro-model.onnx', { create: true })
          .then(function (h) { return h.createWritable(); })
          .then(function (w) {
            return fetch(HF + 'onnx/model_quantized.onnx', { signal: signal })
              .then(function (res) {
                if (!res.ok || !res.body) {
                  throw new Error('O download da voz falhou (' + res.status +
                    '). Tente de novo no Wi-Fi.');
                }
                var reader = res.body.getReader();
                var recebido = 0;
                function passo() {
                  return reader.read().then(function (r) {
                    if (r.done) return recebido;
                    recebido += r.value.length;
                    if (recebido > MODELO_BYTES) {
                      throw new Error('O arquivo da voz veio maior que o esperado. Download interrompido.');
                    }
                    progresso(recebido);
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
                  return dir.removeEntry('kokoro-model.onnx')
                    .catch(function () {});
                }).then(function () { throw e; });
              });
          });
      }).catch(function (e) {
        if (e && (e.name === 'AbortError' || /download|arquivo|maior/i.test(e.message || ''))) throw e;
        throw new Error('Não consegui baixar a voz agora. Confira a internet ' +
          '(prefira o Wi-Fi) e toque em baixar de novo.');
      });
    }
    /* Todos os bins no download (0,5 MB cada): Sofia/Marina não
       pagam download escondido no play. */
    return conferirQuota(totalBytes).then(function () {
      return Promise.all([
      baixarModeloParaOpfs(),
      Promise.all(BINS.map(function (b) {
        return baixarArquivo(HF + 'voices/' + b + '.bin', BIN_BYTES, signal, null);
      })),
      baixarMotor
      ]);
    }).catch(function (e) { controller.abort(); throw e; })
    .then(function (parts) {
      var bins = parts[1];
      if (parts[0] !== MODELO_BYTES ||
          bins.some(function (b) { return b.size !== BIN_BYTES; })) {
        throw new Error('O arquivo da voz veio incompleto. Tente baixar de novo no Wi-Fi.');
      }
      if (signal.aborted) throw new Error('Download cancelado.');
      return opfsDir().then(function (dir) {
        function gravar(nome, blob) {
          return dir.getFileHandle(nome, { create: true }).then(function (h) {
            return h.createWritable();
          }).then(function (w) {
            return w.write(blob).then(function () { return w.close(); });
          });
        }
        return Promise.all(BINS.map(function (b, i) {
          return gravar('kokoro-' + b + '.bin', bins[i]);
        }));
      });
    }).then(function () {
      salvarRegistro({ baixado: true, em: Date.now() });
      baixando = null;
      if (onProgress) onProgress(totalBytes, totalBytes);
      return list();
    }).catch(function (e) {
      baixando = null;
      if (e && e.name === 'AbortError') throw new Error('Download cancelado.');
      throw e;
    });
  }

  function cancelDownload() { if (baixando) baixando.abort(); }

  function remove() {
    cancelDownload();
    carregado = false;
    binsCarregados = {};
    ensurePromise = null; ensureChave = '';
    cancelarFila({});
    var liberar = worker
      ? chamarWorker({ type: 'release' }, [], 5000).catch(function () {})
      : Promise.resolve();
    return liberar.then(function () { return opfsDir(); }).then(function (dir) {
      var nomes = ['kokoro-model.onnx'].concat(
        BINS.map(function (b) { return 'kokoro-' + b + '.bin'; }));
      return Promise.all(nomes.map(function (n) {
        return dir.removeEntry(n).then(function () { return true; })
          .catch(function () {
            /* Não existia = apagado; existe e não apagou = falha. */
            return dir.getFileHandle(n).then(function () { return false; })
              .catch(function () { return true; });
          });
      }));
    }).then(function (resultados) {
      var ok = resultados.every(Boolean);
      if (ok) salvarRegistro({});
      return ok;
    }).catch(function () { return false; });
  }

  /* ---------------- worker ---------------- */

  function ensureWorker() {
    if (worker) return worker;
    worker = new Worker('js/tts-kokoro-worker.js?v=12');
    worker.onmessage = function (event) {
      var msg = event.data || {};
      var p = pendentes[msg.id];
      if (!p) return;
      delete pendentes[msg.id];
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg);
      else p.reject(new Error(msg.error || 'A voz falhou.'));
    };
    worker.onerror = function () {
      Object.keys(pendentes).forEach(function (k) {
        clearTimeout(pendentes[k].timer);
        pendentes[k].reject(new Error('O motor da voz parou.'));
        delete pendentes[k];
      });
      try { worker.terminate(); } catch (e) {}
      worker = null;
      carregado = false;
    };
    return worker;
  }

  function chamarWorker(msg, transfer, timeoutMs) {
    ensureWorker();
    var id = ++workerSeq;
    msg.id = id;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        Object.keys(pendentes).forEach(function (k) {
          clearTimeout(pendentes[k].timer);
          if (k !== String(id)) {
            pendentes[k].reject(new Error('O motor da voz foi reiniciado.'));
          }
          delete pendentes[k];
        });
        if (worker) { try { worker.terminate(); } catch (e) {} }
        worker = null;
        carregado = false;
        reject(new Error('A voz demorou demais nesta frase.'));
      }, timeoutMs || 120000);
      pendentes[id] = { resolve: resolve, reject: reject, timer: timer };
      worker.postMessage(msg, transfer || []);
    });
  }

  /* Destrava o motor: encerra o worker, rejeita pendentes e cancela
     sínteses ainda na fila (prefetch da voz/frase antiga). O próximo
     uso cria worker novo. Usado pelo watchdog do player e na troca
     de voz — sem isso, uma síntese lenta segurava todas as outras. */
  function reset(motivo) {
    geracaoMotor++;
    carregado = false;
    binsCarregados = {};
    ensurePromise = null; ensureChave = '';
    cancelarFila({});
    Object.keys(pendentes).forEach(function (k) {
      clearTimeout(pendentes[k].timer);
      pendentes[k].reject(new Error(motivo || 'O motor da voz foi reiniciado.'));
      delete pendentes[k];
    });
    if (worker) { try { worker.terminate(); } catch (e) {} }
    worker = null;
  }

  /* Bin da receita (base ou expressivo) faltando/corrompido no
     OPFS se repara sozinho com download pequeno e prazo: pf_dora
     despejado derrubava só a Dora p/ o navegador (print 01/01). */
  function garantirBinsExtras(necessarios) {
    var extras = (necessarios || []).filter(function (b) {
      return BINS.indexOf(b) >= 0;
    });
    if (!extras.length) return Promise.resolve();
    return opfsDir().then(function (dir) {
      return Promise.all(extras.map(function (b) {
        return opfsFile('kokoro-' + b + '.bin').then(function (f) {
          if (!f || f.size !== BIN_BYTES) return false;
          /* Tamanho certo não prova bin são: amostra finita e
             não-zero, senão rebaixa (corrompido do mesmo tamanho). */
          return f.arrayBuffer().then(function (buf) {
            var v = new Float32Array(buf);
            var soma = 0;
            for (var i = 0; i < v.length; i += 997) {
              if (!isFinite(v[i])) return false;
              soma += Math.abs(v[i]);
            }
            return soma > 0;
          });
        }).catch(function () { return false; }).then(function (ok) {
          if (ok) return true;
          /* Prazo duro: bin extra sem timeout prendia a troca
             para voz expressiva em "processando" sem fim. */
          var controle = typeof AbortController !== 'undefined'
            ? new AbortController() : null;
          var prazoBin = controle ? setTimeout(function () {
            try { controle.abort(); } catch (e) {}
          }, 25000) : null;
          return baixarArquivo(HF + 'voices/' + b + '.bin', BIN_BYTES,
            controle ? controle.signal : null, null)
            .then(function (blob) {
              if (prazoBin) clearTimeout(prazoBin);
              return blob;
            }, function (e) {
              if (prazoBin) clearTimeout(prazoBin);
              throw e;
            })
            .then(function (blob) {
              if (!blob || blob.size !== BIN_BYTES) {
                throw new Error('O arquivo da voz veio incompleto.');
              }
              return dir.getFileHandle('kokoro-' + b + '.bin', { create: true })
                .then(function (h) { return h.createWritable(); })
                .then(function (w) {
                  return w.write(blob).then(function () { return w.close(); });
                });
            });
        });
      }));
    }).catch(function (e) {
      throw new Error('Não consegui preparar a voz agora (' +
        String((e && e.message) || 'sem internet') +
        '). Conecte no Wi-Fi uma vez e toque em tocar de novo.');
    });
  }

  function v0(id) { return id ? byId(id) : null; }
  function ensureVoice(id) {
    if (!isDownloaded()) {
      /* Registro apagado mas modelo íntegro no OPFS: repara os
         bins e restaura o registro, sem pedir download de novo. */
      return opfsFile('kokoro-model.onnx').then(function (f) {
        if (!f || f.size !== MODELO_BYTES) throw new Error('sem modelo');
        var v0 = id ? byId(id) : null;
        var bins = v0 ? v0.receita.map(function (p) { return p.bin; })
          : BINS_BASE.slice();
        return garantirBinsExtras(bins).then(function () {
          salvarRegistro({ baixado: true, em: Date.now() });
          return ensureVoice(id);
        });
      }).catch(function (e) {
        if (e && /preparar a voz/.test(e.message || '')) throw e;
        throw new Error(
          'Baixe a Dora e as vozes do catálogo antes de usar (uma vez, no Wi-Fi).');
      });
    }
    var v = id ? byId(id) : null;
    var necessarios = v ? v.receita.map(function (parte) { return parte.bin; })
      : BINS_BASE.slice();
    if (carregado && necessarios.every(function (b) { return binsCarregados[b]; })) {
      return Promise.resolve(true);
    }
    /* Dedupe: aquecer + amostra + play pedindo ao mesmo tempo
       compartilham a MESMA preparação (antes duplicava leitura de
       92 MB e criação de sessão). */
    var chave = necessarios.slice().sort().join(',');
    if (ensurePromise && ensureChave === chave) return ensurePromise;
    var anterior = ensurePromise || Promise.resolve();
    ensureChave = chave;
    ensurePromise = anterior.catch(function () {}).then(function () {
      if (carregado && necessarios.every(function (b) { return binsCarregados[b]; })) {
        return true;
      }
      return garantirBinsExtras(necessarios)
        .then(function () { return ensureVoiceInterno(v); });
    }).then(function (r) {
      if (ensureChave === chave) { ensurePromise = null; ensureChave = ''; }
      return r;
    }, function (e) {
      if (ensureChave === chave) { ensurePromise = null; ensureChave = ''; }
      throw e;
    });
    return ensurePromise;
  }
  function ensureVoiceInterno(v) {
    // Só os bins da receita (Mistura usa 2, não 8).
    var necessarios = v ? v.receita.map(function (parte) { return parte.bin; })
      : BINS_BASE.slice();
    if (carregado) {
      var faltam = necessarios.filter(function (b) { return !binsCarregados[b]; });
      if (!faltam.length) return Promise.resolve(true);
      return Promise.all(faltam.map(function (b) {
        return opfsFile('kokoro-' + b + '.bin')
          .then(function (f) { return f.arrayBuffer(); });
      })).then(function (parts) {
        var bins = {};
        faltam.forEach(function (b, i) { bins[b] = parts[i]; });
        return chamarWorker({ type: 'bins', bins: bins }, parts, 30000);
      }).then(function () {
        faltam.forEach(function (b) { binsCarregados[b] = true; });
        return true;
      });
    }
    var leituras = [opfsFile('kokoro-model.onnx')
      .then(function (f) { return f.arrayBuffer(); })];
    necessarios.forEach(function (b) {
      leituras.push(opfsFile('kokoro-' + b + '.bin')
        .then(function (f) { return f.arrayBuffer(); }));
    });
    return Promise.all(leituras).then(function (parts) {
      var bins = {};
      var transfer = [parts[0]];
      necessarios.forEach(function (b, i) {
        bins[b] = parts[i + 1];
        transfer.push(parts[i + 1]);
      });
      return chamarWorker(
        { type: 'init', model: parts[0], bins: bins },
        transfer, 90000);
    }).then(function () {
      carregado = true;
      necessarios.forEach(function (b) { binsCarregados[b] = true; });
      return true;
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
  function synthesizeInterno(id, text, speed) {
    var v = byId(id);
    if (!v) return Promise.reject(new Error('Voz desconhecida.'));
    function falar() {
      var timeout = Math.min(120000, 30000 + String(text || '').length * 180);
      return chamarWorker(
        { type: 'speak', text: String(text || ''), receita: v.receita,
          speed: (speed || 1) * (v.velocidadePerfil || 1) },
        [], timeout);
    }
    return ensureVoice(id).then(falar).catch(function (e) {
      if (/cancelada|reiniciado|Baixe|preparar a voz|demorou|silêncio|inválido|sem som|fonemização/i.test(
          String((e && e.message) || ''))) throw e;
      reset('O motor da voz foi reiniciado para tentar de novo.');
      return ensureVoice(id).then(falar);
    }).then(function (msg) {
      var pcm = new Float32Array(msg.pcm);
      if (!pcm.length) throw new Error('A voz não gerou som nesta frase.');
      var soma = 0, pico = 0;
      for (var i = 0; i < pcm.length; i++) {
        if (!isFinite(pcm[i])) throw new Error('A voz gerou áudio inválido nesta frase.');
        soma += pcm[i] * pcm[i];
        if (Math.abs(pcm[i]) > pico) pico = Math.abs(pcm[i]);
      }
      var rms = Math.sqrt(soma / pcm.length);
      if (!(rms > 0.0015) && !(pico > 0.01)) throw new Error('A voz gerou silêncio nesta frase.');
      try {
        localStorage.setItem('audiolivros_diag_voz', JSON.stringify(
          Object.assign({ voz: id, rms: Math.round(rms * 10000) / 10000,
            pico: Math.round(pico * 1000) / 1000, em: Date.now() },
            msg.diag || {})));
      } catch (e) {}
      var blob = pcmParaWav(pcm, msg.sampleRate || 24000);
      blob.__diag = msg.diag || null;
      return blob;
    });
  }

  A.KokoroVoices = {
    list: list,
    refresh: refresh,
    isKokoro: isKokoro,
    isDownloaded: isDownloaded,
    suportado: suportado,
    download: download,
    cancelDownload: cancelDownload,
    remove: remove,
    synthesize: synthesize,
    ensureVoice: ensureVoice,
    isWarm: function () { return carregado; },
    reset: reset,
    cancelQueued: cancelarFila,
    receitaId: function (id) {
      var v = byId(id);
      if (!v) return String(id || '');
      return id + ':' + v.receita.map(function (parte) {
        return parte.bin + '@' + parte.peso;
      }).join('+') + ':' + (v.velocidadePerfil || 1);
    },
    totalMB: TOTAL_MB,
    primeiraVezMB: TOTAL_MB + MOTOR_MB
  };
})();
