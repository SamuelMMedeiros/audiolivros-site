/*
 * Audiolivros — backup opcional no Google Drive (só o livro).
 *
 * Para quem quiser: conectar o Drive, escolher a pasta e guardar
 * nela o ARQUIVO ORIGINAL de cada livro (EPUB/PDF/TXT/MD/HTML).
 * Nunca sobem estatísticas, marcadores, progresso, áudio gerado nem
 * texto extraído — estatísticas ficam na conta/site.
 *
 * Permissão mínima: escopo drive.file — o app só enxerga arquivos
 * que ele mesmo criou ou que a pessoa escolher no seletor. O token
 * fica só na memória (cerca de 1 hora), nunca é guardado; sem
 * servidor, não há envio com o site fechado.
 *
 * Sem ativação na configuração (js/config-conta.js), nada chama
 * rede e a interface rotula "ainda não configurado neste site".
 */
(function () {
  'use strict';

  var A = (window.Audiolivros = window.Audiolivros || {});
  var CFG = window.AUDIOLIVROS_CONFIG || {};
  var DRIVE_CFG = CFG.drive || {};
  var CLIENT_ID = (CFG.google && CFG.google.clientId) || '';
  var ESCOPO = 'https://www.googleapis.com/auth/drive.file';
  var CONFIG_KEY = 'audiolivros_drive';
  var CHUNK = 8 * 1024 * 1024;

  var token = '';
  var tokenExpiraEm = 0;
  var tokenClient = null;
  var gisPromise = null;
  var pickerPromise = null;

  function ativo() {
    return !!(DRIVE_CFG.ativo && CLIENT_ID && DRIVE_CFG.pickerApiKey && DRIVE_CFG.appId);
  }

  function config() {
    try { return JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function salvarConfig(patch) {
    var next = Object.assign({}, config(), patch || {});
    try { localStorage.setItem(CONFIG_KEY, JSON.stringify(next)); } catch (e) {}
    return next;
  }
  function conectado() {
    return !!(token && tokenExpiraEm > Date.now());
  }

  function carregarScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      var timer = setTimeout(function () {
        s.remove();
        reject(new Error('O serviço do Google demorou demais. Confira a conexão e tente de novo.'));
      }, 15000);
      s.onload = function () { clearTimeout(timer); resolve(); };
      s.onerror = function () {
        clearTimeout(timer);
        reject(new Error('Não carregou o serviço do Google. Confira a conexão.'));
      };
      document.head.appendChild(s);
    });
  }
  function garantirGis() {
    if (window.google && google.accounts && google.accounts.oauth2) {
      return Promise.resolve();
    }
    if (!gisPromise) {
      gisPromise = carregarScript('https://accounts.google.com/gsi/client')
        .catch(function (e) { gisPromise = null; throw e; });
    }
    return gisPromise;
  }
  function garantirPicker() {
    if (window.google && google.picker) return Promise.resolve();
    if (!pickerPromise) {
      pickerPromise = carregarScript('https://apis.google.com/js/api.js')
        .then(function () {
          return new Promise(function (resolve, reject) {
            window.gapi.load('picker', {
              callback: resolve,
              onerror: function () { reject(new Error('Não carregou o seletor de pasta do Google.')); }
            });
          });
        }).catch(function (e) { pickerPromise = null; throw e; });
    }
    return pickerPromise;
  }

  // Pede o token (popup do Google). Só a partir de um toque da
  // pessoa — nunca sozinho ao abrir a página.
  function conectar(emailHint) {
    if (!ativo()) return Promise.reject(new Error('Não foi possível conectar ao Drive agora. Tente de novo.'));
    return garantirGis().then(function () {
      return new Promise(function (resolve, reject) {
        tokenClient = google.accounts.oauth2.initTokenClient({
          client_id: CLIENT_ID,
          scope: ESCOPO,
          include_granted_scopes: false,
          login_hint: emailHint || undefined,
          callback: function (resp) {
            if (resp && resp.access_token) {
              var escopos = String(resp.scope || '');
              if (escopos.indexOf('drive.file') < 0) {
                reject(new Error('A permissão do Drive não foi concedida.'));
                return;
              }
              token = resp.access_token;
              tokenExpiraEm = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
              salvarConfig({ consentiuDrive: true });
              resolve(true);
            } else {
              reject(new Error('A conexão com o Drive foi cancelada.'));
            }
          },
          error_callback: function () {
            reject(new Error('A conexão com o Drive foi cancelada ou bloqueada.'));
          }
        });
        var jaConsentiu = !!config().consentiuDrive;
        tokenClient.requestAccessToken({
          prompt: jaConsentiu ? 'select_account' : 'select_account consent'
        });
      });
    }).then(function () {
      return api('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName),storageQuota(limit,usage)')
        .then(function (sobre) {
          var email = sobre && sobre.user && sobre.user.emailAddress;
          if (email) salvarConfig({ email: email });
          return { email: email || '', quota: (sobre && sobre.storageQuota) || null };
        });
    });
  }

  function desconectarLocal() {
    token = '';
    tokenExpiraEm = 0;
    // Pasta fica lembrada para reconectar fácil; e-mail não.
    salvarConfig({ email: '' });
  }

  /* Revoga a permissão no Google. Honesto: sem token em memória
     não dá para revogar daqui (resolve false e a tela manda
     conectar antes ou remover em myaccount.google.com); com token,
     só resolve true quando o Google confirma no callback. */
  function revogar() {
    var atual = token;
    if (!atual) return Promise.resolve(false);
    return garantirGis().then(function () {
      return new Promise(function (resolve) {
        var feito = false;
        var timer = setTimeout(function () {
          if (!feito) { feito = true; resolve(false); }
        }, 10000);
        google.accounts.oauth2.revoke(atual, function () {
          if (feito) return;
          feito = true;
          clearTimeout(timer);
          desconectarLocal();
          salvarConfig({ folderId: '', folderName: '', email: '',
            consentiuDrive: false });
          resolve(true);
        });
      });
    }).catch(function () { return false; });
  }

  function api(url, options) {
    options = options || {};
    options.headers = Object.assign({}, options.headers || {}, {
      Authorization: 'Bearer ' + token
    });
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 30000) : null;
    if (ctrl && !options.signal) options.signal = ctrl.signal;
    return fetch(url, options).then(function (res) {
      if (timer) clearTimeout(timer);
      if (res.status === 401) {
        desconectarLocal();
        throw new Error('A permissão do Drive expirou. Conecte de novo para continuar.');
      }
      if (!res.ok) {
        return res.text().then(function () {
          throw new Error('O Google Drive respondeu com erro (' + res.status + '). Tente de novo.');
        });
      }
      if (res.status === 204) return null;
      return res.json();
    });
  }

  /* ---------------- pasta ---------------- */

  function escolherPasta() {
    if (!conectado()) return Promise.reject(new Error('Conecte o Drive primeiro.'));
    return garantirPicker().then(function () {
      return new Promise(function (resolve, reject) {
        var view = new google.picker.DocsView(google.picker.ViewId.FOLDERS)
          .setSelectFolderEnabled(true)
          .setIncludeFolders(true)
          .setMimeTypes('application/vnd.google-apps.folder');
        var picker = new google.picker.PickerBuilder()
          .setAppId(String(DRIVE_CFG.appId))
          .setOAuthToken(token)
          .setDeveloperKey(DRIVE_CFG.pickerApiKey)
          .setLocale('pt-BR')
          .setTitle('Escolha a pasta do backup')
          .addView(view)
          .setCallback(function (data) {
            if (data.action === google.picker.Action.PICKED) {
              var doc = data.docs && data.docs[0];
              if (!doc) { reject(new Error('Nenhuma pasta escolhida.')); return; }
              if (doc.driveId) {
                reject(new Error(
                  'Pasta em drive compartilhado é um recurso futuro. ' +
                  'Escolha uma pasta do seu Drive pessoal.'));
                return;
              }
              salvarConfig({ folderId: doc.id, folderName: doc.name || 'Pasta escolhida' });
              resolve({ folderId: doc.id, folderName: doc.name || 'Pasta escolhida' });
            } else if (data.action === google.picker.Action.CANCEL) {
              reject(new Error('Escolha de pasta cancelada.'));
            }
          })
          .build();
        picker.setVisible(true);
      });
    });
  }

  // Alternativa sem seletor: pasta própria criada pelo app.
  function criarPastaPropria() {
    if (!conectado()) return Promise.reject(new Error('Conecte o Drive primeiro.'));
    var q = encodeURIComponent(
      "appProperties has {key='audiolivrosPasta' and value='1'} and trashed=false");
    return api('https://www.googleapis.com/drive/v3/files?q=' + q +
      '&fields=files(id,name)&pageSize=5').then(function (res) {
      var existente = res && res.files && res.files[0];
      if (existente) {
        salvarConfig({ folderId: existente.id, folderName: existente.name });
        return { folderId: existente.id, folderName: existente.name };
      }
      return api('https://www.googleapis.com/drive/v3/files?fields=id,name', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Audiolivros — Backup',
          mimeType: 'application/vnd.google-apps.folder',
          appProperties: { audiolivrosPasta: '1' }
        })
      }).then(function (pasta) {
        salvarConfig({ folderId: pasta.id, folderName: pasta.name });
        return { folderId: pasta.id, folderName: pasta.name };
      });
    });
  }

  /* ---------------- backup / restauração ---------------- */

  function nomeArquivo(livro, meta) {
    var base = [livro.titulo || 'Livro', livro.autor || '']
      .filter(Boolean).join(' — ')
      .replace(/[\\/:*?"<>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    var ext = '';
    var nomeOriginal = String((meta && meta.nome) || '');
    var m = nomeOriginal.match(/\.[a-z0-9]+$/i);
    if (m) ext = m[0].toLowerCase();
    else if (livro.formato) ext = '.' + String(livro.formato).toLowerCase();
    return base + ext;
  }

  function listarBackups() {
    if (!conectado()) return Promise.reject(new Error('Conecte o Drive primeiro.'));
    var q = encodeURIComponent(
      "appProperties has {key='audiolivros' and value='1'} and trashed=false");
    var campos = encodeURIComponent(
      'nextPageToken,files(id,name,size,mimeType,modifiedTime,parents,appProperties)');
    var todos = [];
    function pagina(pageToken) {
      var url = 'https://www.googleapis.com/drive/v3/files?q=' + q +
        '&fields=' + campos + '&pageSize=100&orderBy=modifiedTime desc' +
        (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
      return api(url).then(function (res) {
        todos = todos.concat((res && res.files) || []);
        if (res && res.nextPageToken) return pagina(res.nextPageToken);
        return todos;
      });
    }
    return pagina('');
  }

  function enviarResumivel(metaDrive, blob, onProgress, signal) {
    return fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': metaDrive.mimeType || 'application/octet-stream',
        'X-Upload-Content-Length': String(blob.size)
      },
      body: JSON.stringify(metaDrive),
      signal: signal
    }).then(function (res) {
      if (res.status === 401) {
        desconectarLocal();
        throw new Error('A permissão do Drive expirou. Conecte de novo para continuar.');
      }
      if (!res.ok) throw new Error('O Drive não aceitou iniciar o envio (' + res.status + ').');
      var sessao = res.headers.get('Location');
      if (!sessao) throw new Error('O Drive não devolveu a sessão de envio.');
      return sessao;
    }).then(function (sessao) {
      // A URI da sessão é credencial temporária: só na memória.
      return new Promise(function (resolve, reject) {
        var offset = 0;
        var tentativas = 0;
        function enviarChunk() {
          if (signal && signal.aborted) { reject(new Error('Envio cancelado.')); return; }
          var fim = Math.min(blob.size, offset + CHUNK);
          var parte = blob.slice(offset, fim);
          var xhr = new XMLHttpRequest();
          xhr.open('PUT', sessao, true);
          xhr.setRequestHeader('Content-Range',
            'bytes ' + offset + '-' + (fim - 1) + '/' + blob.size);
          xhr.upload.onprogress = function (e) {
            if (onProgress && e.lengthComputable) {
              onProgress(Math.min(blob.size, offset + e.loaded), blob.size);
            }
          };
          xhr.onload = function () {
            if (xhr.status === 200 || xhr.status === 201) {
              try { resolve(JSON.parse(xhr.responseText)); }
              catch (e) { resolve({}); }
              return;
            }
            if (xhr.status === 308) {
              var range = xhr.getResponseHeader('Range') || '';
              var m = range.match(/bytes=0-(\d+)/);
              offset = m ? Number(m[1]) + 1 : fim;
              tentativas = 0;
              if (onProgress) onProgress(offset, blob.size);
              enviarChunk();
              return;
            }
            if ((xhr.status === 429 || xhr.status >= 500) && tentativas < 4) {
              tentativas++;
              setTimeout(enviarChunk, 1000 * Math.pow(2, tentativas));
              return;
            }
            reject(new Error('O envio para o Drive falhou (' + xhr.status + ').'));
          };
          xhr.onerror = function () {
            if (tentativas < 4) {
              tentativas++;
              setTimeout(enviarChunk, 1000 * Math.pow(2, tentativas));
            } else {
              reject(new Error('A conexão caiu durante o envio para o Drive.'));
            }
          };
          if (signal) {
            signal.addEventListener('abort', function () {
              try { xhr.abort(); } catch (e) {}
              reject(new Error('Envio cancelado.'));
            }, { once: true });
          }
          xhr.send(parte);
        }
        if (blob.size === 0) { reject(new Error('Arquivo original vazio.')); return; }
        enviarChunk();
      });
    });
  }

  // Sobe o original de um livro. Se o mesmo conteúdo (SHA-256) já
  // está no Drive, não reenvia: só vincula.
  function backupLivro(livro, meta, blob, onProgress, signal) {
    var cfg = config();
    if (!conectado()) return Promise.reject(new Error('Conecte o Drive primeiro.'));
    if (!cfg.folderId) return Promise.reject(new Error('Escolha a pasta do backup primeiro.'));
    if (!blob) return Promise.reject(new Error('Este livro não tem o arquivo original neste aparelho.'));
    return listarBackups().then(function (existentes) {
      var mesmo = existentes.filter(function (f) {
        return f.appProperties && meta.sha256 &&
          f.appProperties.sha256 === meta.sha256;
      })[0];
      if (mesmo) return { fileId: mesmo.id, jaEstava: true };
      var metaDrive = {
        name: nomeArquivo(livro, meta),
        mimeType: meta.tipo || blob.type || 'application/octet-stream',
        parents: [cfg.folderId],
        appProperties: {
          audiolivros: '1',
          sha256: meta.sha256 || '',
          formato: String(livro.formato || '').toLowerCase(),
          isbn: String(livro.isbn || '').replace(/[^0-9Xx]/g, '')
        }
      };
      return enviarResumivel(metaDrive, blob, onProgress, signal)
        .then(function (arquivo) {
          return { fileId: arquivo.id, jaEstava: false };
        });
    });
  }

  function baixarBackup(fileId) {
    if (!conectado()) return Promise.reject(new Error('Conecte o Drive primeiro.'));
    return fetch('https://www.googleapis.com/drive/v3/files/' +
      encodeURIComponent(fileId) + '?alt=media', {
      headers: { Authorization: 'Bearer ' + token }
    }).then(function (res) {
      if (res.status === 401) {
        desconectarLocal();
        throw new Error('A permissão do Drive expirou. Conecte de novo para continuar.');
      }
      if (!res.ok) throw new Error('Não consegui baixar esse livro do Drive (' + res.status + ').');
      return res.blob();
    });
  }

  /* ---------------- foto de perfil ----------------
   * A foto recortada/comprimida pode ficar na mesma pasta escolhida
   * para o backup, para não pesar no site nem no banco. Só sobe por
   * ação da pessoa; o arquivo é identificado por appProperties e
   * nunca entra na lista de backups de livros. */
  function enviarFotoPerfil(blob) {
    var cfg = config();
    if (!conectado()) return Promise.reject(new Error('Conecte o Drive primeiro.'));
    if (!cfg.folderId) return Promise.reject(new Error('Escolha a pasta do backup primeiro.'));
    if (!blob || !blob.size) return Promise.reject(new Error('Foto vazia.'));
    if (blob.size > 2 * 1024 * 1024) {
      return Promise.reject(new Error('A foto ficou grande demais. Tente outra imagem.'));
    }
    var metaDrive = {
      name: 'Foto de perfil — Audiolivros.jpg',
      mimeType: 'image/jpeg',
      parents: [cfg.folderId],
      appProperties: { audiolivrosFotoPerfil: '1' }
    };
    return enviarResumivel(metaDrive, blob).then(function (arquivo) {
      return { fileId: arquivo.id };
    });
  }

  function baixarArquivo(fileId) {
    return baixarBackup(fileId);
  }

  function apagarArquivo(fileId) {
    if (!conectado() || !fileId) return Promise.resolve(false);
    return fetch('https://www.googleapis.com/drive/v3/files/' +
      encodeURIComponent(fileId), {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + token }
    }).then(function (res) {
      if (res.status === 401) desconectarLocal();
      return res.ok || res.status === 404;
    }).catch(function () { return false; });
  }

  A.Drive = {
    ativo: ativo,
    config: config,
    conectado: conectado,
    conectar: conectar,
    desconectarLocal: desconectarLocal,
    revogar: revogar,
    escolherPasta: escolherPasta,
    criarPastaPropria: criarPastaPropria,
    listarBackups: listarBackups,
    backupLivro: backupLivro,
    baixarBackup: baixarBackup,
    enviarFotoPerfil: enviarFotoPerfil,
    baixarArquivo: baixarArquivo,
    apagarArquivo: apagarArquivo,
    nomeArquivo: nomeArquivo
  };
})();
