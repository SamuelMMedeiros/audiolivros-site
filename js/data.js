/*
 * Audiolivros (site) — dados locais.
 *
 * Tudo fica no seu navegador: IndexedDB para biblioteca/capítulos/
 * marcadores/cache/estatísticas e localStorage para configurações.
 * Nenhum livro sai da máquina; sem chave, sem servidor.
 *
 * Contrato consumido por app.js:
 *   window.Audiolivros = { DB, Settings, DEFAULT_SETTINGS, Importer,
 *                          Metadata, Text, Player, Voices }
 * Este arquivo define DB, Settings e DEFAULT_SETTINGS.
 * Ordem de carga: data.js -> importer.js -> player.js -> app.js
 */
(function () {
  'use strict';

  var A = (window.Audiolivros = window.Audiolivros || {});

  /* ------------------------------------------------------------------ *
   * Configurações — espelho do app Android (data/SettingsStore.kt),
   * nomes traduzidos para pt-BR camelCase e mesmos valores padrão.
   * ------------------------------------------------------------------ */
  var DEFAULT_SETTINGS = {
    // Aparência
    tema: 'SISTEMA',          // SISTEMA | CLARO | ESCURO
    corDaCapa: true,          // app todo na cor da capa enquanto toca
    capaTelaCheia: true,      // capa em tela cheia no fundo do player
    desfoque: 0.55,           // 0 = sem desfoque, 1 = forte
    tamanhoCards: 1,          // 0 compacto, 1 normal, 2 grande
    fonte: 1.0,               // escala da fonte da interface
    animacoes: true,          // animações expressivas
    // Player
    passoVoltar: 15,          // segundos
    passoAvancar: 15,         // segundos
    velocidadePadrao: 1.0,
    sonoPadrao: 0,            // 0 = desligado; timer só se a pessoa ligar
    sonoPadraoV2Aplicada: false,
    sonoFade: true,           // baixar o volume no fim do timer
    retomarAoAbrir: true,
    modoCarro: false,
    // Voz
    vozPadrao: 'navegador-padrao', // 01/01/2027: só voz do navegador (speechSynthesis pt-BR)
    doraPadraoAplicada: true,
    doraPadraoV2Aplicada: true,
    vozNavegadorV1Aplicada: false, // migração única: aposenta vozes neurais/online salvas
    vozOnlinePermitida: true, // permite a melhor pt-BR do navegador (Google/Microsoft natural); desligar = só local
    processamentoRapidoOnline: false, // aposentado: nenhum servidor de voz
    tomVoz: 1.0,
    ritmoVoz: 1.0,
    vozesFavoritas: [],       // ids do catálogo de vozes favoritados
    filtroVozes: { busca: '', filtros: [] }, // filtro salvo do catálogo
    // Biblioteca (prateleiras)
    mostrarContinuar: true,
    mostrarQuero: true,
    mostrarRecentes: true,
    mostrarSeries: true,
    mostrarColecoes: true,
    mostrarSoTexto: true,
    ordenacao: 'RECENTES',    // RECENTES | TITULO | AUTOR | PROGRESSO
    mostrarProgresso: true,
    mostrarRestante: true,
    // Geração e armazenamento
    capitulosFrente: 1,       // capítulos preparados à frente (por demanda)
    metadadosSoWifi: false,   // buscar metadados/capa só no Wi-Fi
    // Leitura
    destaqueFrase: true,
    fonteLeitura: 17,
    sepia: false,
    // Acessibilidade
    alvosGrandes: false,
    altoContraste: false,
    reduzirAnimacoes: false,
    // Conta
    conta: { nome: '', email: '', foto: '', teste: false, logado: false, expiraEm: 0, userId: '', provedor: '',
      bio: '', cidade: '', nascimento: '', fotoOrigem: '', fotoDriveId: '', fotoGoogle: '', fotoForma: 'circulo', fotoDrivePendente: '' }
  };

  var SETTINGS_KEY = 'audiolivros_settings';

  function cloneDefaults() {
    return JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  }

  // Mescla recursiva: o que foi salvo vence, o resto vem do padrão.
  // Chave desconhecida do salvo é descartada (não polui o objeto).
  function mergeSettings(base, saved) {
    var out = {};
    Object.keys(base).forEach(function (k) {
      var b = base[k];
      var s = saved ? saved[k] : undefined;
      if (b && typeof b === 'object' && !Array.isArray(b)) {
        out[k] = mergeSettings(b, s && typeof s === 'object' ? s : null);
      } else if (s === undefined || s === null || typeof s !== typeof b) {
        out[k] = b;
      } else {
        out[k] = s;
      }
    });
    return out;
  }

  function clampNum(v, min, max, padrao) {
    v = Number(v);
    return isFinite(v) ? Math.min(max, Math.max(min, v)) : padrao;
  }
  /* Ajuste salvo/backup adulterado não entra fora da faixa nem com
     enum inventado (velocidade 99, sono -999, tema qualquer). */
  function sanearSettings(c) {
    c.passoVoltar = clampNum(c.passoVoltar, 5, 60, 15);
    c.passoAvancar = clampNum(c.passoAvancar, 5, 60, 15);
    c.velocidadePadrao = clampNum(c.velocidadePadrao, 0.5, 3, 1);
    c.sonoPadrao = [-1, 0, 5, 10, 15, 30, 45, 60].indexOf(Number(c.sonoPadrao)) >= 0
      ? Number(c.sonoPadrao) : 0;
    c.ritmoVoz = clampNum(c.ritmoVoz, 0.5, 1.5, 1);
    c.tomVoz = clampNum(c.tomVoz, 0.5, 1.5, 1);
    c.desfoque = clampNum(c.desfoque, 0, 1, 0.55);
    c.fonte = clampNum(c.fonte, 0.85, 1.3, 1);
    c.fonteLeitura = clampNum(c.fonteLeitura, 14, 24, 17);
    c.capitulosFrente = Math.round(clampNum(c.capitulosFrente, 0, 10, 1));
    c.tamanhoCards = [0, 1, 2].indexOf(Number(c.tamanhoCards)) >= 0
      ? Number(c.tamanhoCards) : 1;
    if (['SISTEMA', 'CLARO', 'ESCURO'].indexOf(c.tema) < 0) c.tema = 'SISTEMA';
    if (['RECENTES', 'TITULO', 'AUTOR', 'PROGRESSO'].indexOf(c.ordenacao) < 0) {
      c.ordenacao = 'RECENTES';
    }
    c.vozesFavoritas = (Array.isArray(c.vozesFavoritas) ? c.vozesFavoritas : [])
      .filter(function (x) { return typeof x === 'string' && x.length <= 80; })
      .slice(0, 100);
    if (!c.filtroVozes || typeof c.filtroVozes !== 'object') {
      c.filtroVozes = { busca: '', filtros: [] };
    }
    c.filtroVozes.busca = String(c.filtroVozes.busca || '').slice(0, 120);
    c.filtroVozes.filtros = (Array.isArray(c.filtroVozes.filtros)
      ? c.filtroVozes.filtros : []).filter(function (x) {
        return typeof x === 'string' && x.length <= 40;
      }).slice(0, 10);
    if (typeof c.vozPadrao !== 'string' || c.vozPadrao.length > 120 ||
        /^(kokoro|piper|qwen|vox|online):/.test(c.vozPadrao) ||
        /^voicestudio-/.test(c.vozPadrao)) {
      c.vozPadrao = 'navegador-padrao';
    }
    c.processamentoRapidoOnline = false;
    return c;
  }

  var Settings = {
    load: function () {
      try {
        var raw = localStorage.getItem(SETTINGS_KEY);
        if (!raw) return cloneDefaults();
        var merged = mergeSettings(DEFAULT_SETTINGS, JSON.parse(raw));
        // Migração única (30/12/2026): quem estava na voz padrão do
        // navegador passa para a Dora Clara, a nova voz padrão.
        // Quem escolheu uma voz específica mantém a escolha, e
        // trocar depois não é desfeito (a marca fica salva).
        // Só recursos futuros sem motor voltam para a Dora; as
        // expressivas narram no motor leve e podem ficar selecionadas.
        if (!merged.vozNavegadorV1Aplicada) {
          /* 01/01/2027 (Samuel): esquece outras vozes — só a voz do
             navegador. Migração única aposenta escolha neural/online
             salva, desliga o servidor de voz e permite a melhor
             pt-BR do navegador (Google/Microsoft natural, que pode
             ser online); quem quiser só local desliga em Vozes. */
          merged.vozNavegadorV1Aplicada = true;
          merged.doraPadraoAplicada = true;
          merged.doraPadraoV2Aplicada = true;
          if (/^(kokoro|piper|qwen|vox|online):/.test(String(merged.vozPadrao || '')) ||
              /^voicestudio-/.test(String(merged.vozPadrao || ''))) {
            merged.vozPadrao = 'navegador-padrao';
          }
          merged.processamentoRapidoOnline = false;
          merged.vozOnlinePermitida = true;
          merged.tomVoz = 1;
          merged.ritmoVoz = 1;
          Settings.save(merged);
        }
        if (!merged.sonoPadraoV2Aplicada) {
          merged.sonoPadraoV2Aplicada = true;
          if (Number(merged.sonoPadrao) === 30) merged.sonoPadrao = 0;
          Settings.save(merged);
        }
        return sanearSettings(merged);
      } catch (e) {
        return cloneDefaults();
      }
    },
    save: function (s) {
      var clean = sanearSettings(mergeSettings(DEFAULT_SETTINGS, s || {}));
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(clean));
      } catch (e) { /* armazenamento cheio/bloqueado: segue sem salvar */ }
      return clean;
    }
  };

  /* ------------------------------------------------------------------ *
   * IndexedDB
   *
   * Lojas:
   *   livros         id (auto)   {id,titulo,autor,isbn,sinopse,serie,
   *                    numeroSerie,editora,ano,paginas,formato,capaBlob,
   *                    corCapa,status,colecao,vozId,velocidade,adicionadoEm,
   *                    ultimoPlay,capituloAtual,fraseAtual,totalFrases,
   *                    duracaoEstimadaMs}
   *                    status: QUERO_OUVIR | OUVINDO | OUVIDO (igual ao app)
   *   capitulos      [livroId,indice]  {livroId,indice,titulo,frases[]}
   *   marcadores     id (auto)   {id,livroId,capitulo,frase,nota,trecho,criadoEm}
   *   cacheMetadados key         {key,payload,negative,createdAt}
   *   estatisticas   dia         {dia,segundos}  dia = 'AAAA-MM-DD'
   * ------------------------------------------------------------------ */
  var DB_NAME = 'audiolivros';
  var DB_VERSION = 3;
  var dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!window.indexedDB) {
        reject(new Error('Este navegador não suporta IndexedDB.'));
        return;
      }
      var req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains('livros')) {
          db.createObjectStore('livros', { keyPath: 'id', autoIncrement: true });
        }
        if (!db.objectStoreNames.contains('capitulos')) {
          var cap = db.createObjectStore('capitulos', { keyPath: ['livroId', 'indice'] });
          cap.createIndex('livroId', 'livroId', { unique: false });
        }
        if (!db.objectStoreNames.contains('marcadores')) {
          var mar = db.createObjectStore('marcadores', { keyPath: 'id', autoIncrement: true });
          mar.createIndex('livroId', 'livroId', { unique: false });
        }
        if (!db.objectStoreNames.contains('cacheMetadados')) {
          db.createObjectStore('cacheMetadados', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('estatisticas')) {
          db.createObjectStore('estatisticas', { keyPath: 'dia' });
        }
        // v2: arquivo original do livro (para backup no Drive).
        // Metadados e blob em lojas separadas: listar a biblioteca
        // nunca carrega os arquivos originais junto.
        if (!db.objectStoreNames.contains('originais')) {
          db.createObjectStore('originais', { keyPath: 'livroId' });
        }
        if (!db.objectStoreNames.contains('originaisArquivo')) {
          db.createObjectStore('originaisArquivo', { keyPath: 'livroId' });
        }
        // v3: foto de perfil recortada/comprimida neste aparelho
        // (cópia local; a principal pode ficar no Drive do usuário).
        if (!db.objectStoreNames.contains('perfil')) {
          db.createObjectStore('perfil', { keyPath: 'chave' });
        }
      };
      req.onsuccess = function () {
        var db = req.result;
        // Outra aba pedindo upgrade: fecha para não travar.
        db.onversionchange = function () { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = function () {
        dbPromise = null;
        reject(req.error || new Error('Não consegui abrir o banco local.'));
      };
      req.onblocked = function () {
        dbPromise = null; // fechar a outra aba libera a próxima tentativa
        reject(new Error('Banco local ocupado por outra aba. Feche as outras abas do Audiolivros e tente de novo.'));
      };
    });
    return dbPromise;
  }

  function reqPromise(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function txDone(tx) {
    return new Promise(function (resolve, reject) {
      tx.oncomplete = function () { resolve(); };
      tx.onerror = function () { reject(tx.error); };
      tx.onabort = function () { reject(tx.error || new Error('Transação cancelada.')); };
    });
  }

  // Executa fn(tx) e resolve com o retorno dela depois que a transação fecha.
  function run(stores, mode, fn) {
    return open().then(function (db) {
      var tx = db.transaction(stores, mode);
      var done = txDone(tx);
      var result;
      try {
        result = fn(tx);
      } catch (e) {
        try { tx.abort(); } catch (_) {}
        throw e;
      }
      return Promise.resolve(result).then(function (value) {
        return done.then(function () { return value; });
      });
    });
  }

  function normalizeDay(dia) {
    if (dia instanceof Date) {
      var m = String(dia.getMonth() + 1).padStart(2, '0');
      var d = String(dia.getDate()).padStart(2, '0');
      return dia.getFullYear() + '-' + m + '-' + d;
    }
    return String(dia || '').slice(0, 10);
  }

  function blobToBase64(blob) {
    return blob.arrayBuffer().then(function (buf) {
      var bytes = new Uint8Array(buf);
      var bin = '';
      var CHUNK = 0x8000;
      for (var i = 0; i < bytes.length; i += CHUNK) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      return { __blob: true, type: blob.type || '', base64: btoa(bin) };
    });
  }

  function base64ToBlob(obj) {
    var bin = atob(obj.base64 || '');
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: obj.type || '' });
  }

  // Chaves do IndexedDB são numéricas: id vindo de dataset/backup em
  // texto precisa virar Number, senão delete/get não acham nada.
  function numericId(id) {
    var n = Number(id);
    return isFinite(n) && String(id).trim() !== '' ? n : id;
  }

  // Capa vinda de backup: só imagem de verdade (magic bytes), nunca
  // tipo declarado. SVG fica fora (pode carregar script).
  function imageTypeFromBytes(bytes) {
    if (!bytes || bytes.length < 12) return '';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
        ((bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69) )) return 'image/avif';
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
    return '';
  }

  // Hosts de capa conhecidos — mesma lista do importer.js
  // (coverHostAllowed) e dos hosts que a CSP libera em connect-src:
  // books.google só .com/.com.br, Amazon/archive.org por subdomínio.
  var COVER_HOSTS = ['covers.openlibrary.org', 'books.google.com', 'books.google.com.br',
    'images-na.ssl-images-amazon.com', 'm.media-amazon.com', 'archive.org'];

  // URL de capa guardada: só data: de imagem ou https de host conhecido.
  // Qualquer outra coisa (javascript:, host arbitrário de backup) é
  // descartada. Mesmo a de host conhecido nunca é exibida como
  // hotlink pela interface (app.js só mostra blob/data: local) —
  // fica só o registro, sem injeção em CSS nem busca remota.
  function safeCoverUrl(url) {
    var u = String(url || '');
    if (/^data:image\/(jpeg|png|gif|webp|avif|bmp);base64,/i.test(u)) return u;
    try {
      var parsed = new URL(u);
      if (parsed.protocol !== 'https:') return null;
      var host = parsed.hostname.toLowerCase();
      var ok = COVER_HOSTS.indexOf(host) !== -1 ||
        /\.(ssl-images-amazon|media-amazon)\.com$/.test(host) ||
        host === 'archive.org' || /\.archive\.org$/.test(host);
      return ok ? u : null;
    } catch (e) { return null; }
  }

  var DB = {
    open: open,

    allBooks: function () {
      return run(['livros'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('livros').getAll());
      }).then(function (books) { return books || []; });
    },

    // Insere (sem id) ou atualiza (com id). Resolve com o id.
    putBook: function (book) {
      var copy = Object.assign({}, book);
      if (!copy.adicionadoEm) copy.adicionadoEm = Date.now();
      return run(['livros'], 'readwrite', function (tx) {
        return reqPromise(tx.objectStore('livros').put(copy));
      }).then(function (id) {
        book.id = id;
        return id;
      });
    },

    // Apaga o livro junto com capítulos e marcadores dele.
    deleteBook: function (id) {
      id = numericId(id);
      return run(['livros', 'capitulos', 'marcadores', 'originais', 'originaisArquivo'], 'readwrite', function (tx) {
        tx.objectStore('livros').delete(id);
        tx.objectStore('originais').delete(id);
        tx.objectStore('originaisArquivo').delete(id);
        ['capitulos', 'marcadores'].forEach(function (name) {
          var idx = tx.objectStore(name).index('livroId');
          var cursorReq = idx.openCursor(IDBKeyRange.only(id));
          cursorReq.onsuccess = function () {
            var cursor = cursorReq.result;
            if (cursor) { cursor.delete(); cursor.continue(); }
          };
        });
      }).then(function () { return true; });
    },

    getChapters: function (bookId) {
      bookId = numericId(bookId);
      return run(['capitulos'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('capitulos').index('livroId').getAll(bookId));
      }).then(function (chapters) {
        return (chapters || []).sort(function (a, b) { return a.indice - b.indice; });
      });
    },

    // Substitui todos os capítulos do livro.
    putChapters: function (bookId, chapters) {
      bookId = numericId(bookId);
      return run(['capitulos'], 'readwrite', function (tx) {
        var store = tx.objectStore('capitulos');
        var idx = store.index('livroId');
        var cursorReq = idx.openCursor(IDBKeyRange.only(bookId));
        return new Promise(function (resolve, reject) {
          cursorReq.onsuccess = function () {
            var cursor = cursorReq.result;
            if (cursor) { cursor.delete(); cursor.continue(); return; }
            (chapters || []).forEach(function (ch, i) {
              store.put({
                livroId: bookId,
                indice: typeof ch.indice === 'number' ? ch.indice : i,
                titulo: ch.titulo || ('Capítulo ' + (i + 1)),
                frases: Array.isArray(ch.frases) ? ch.frases : [],
                // Classificação da seção (créditos/sumário/...):
                // validada na entrada; inválida vira null e a
                // interface reclassifica pelo título/texto.
                secao: A.Secoes ? A.Secoes.sanitizarSecao(ch.secao) : null
              });
            });
            resolve((chapters || []).length);
          };
          cursorReq.onerror = function () { reject(cursorReq.error); };
        });
      });
    },

    bookmarks: function (bookId) {
      bookId = numericId(bookId);
      return run(['marcadores'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('marcadores').index('livroId').getAll(bookId));
      }).then(function (list) {
        return (list || []).sort(function (a, b) { return (b.criadoEm || 0) - (a.criadoEm || 0); });
      });
    },

    addBookmark: function (b) {
      var copy = Object.assign({}, b);
      copy.livroId = numericId(copy.livroId);
      if (!copy.criadoEm) copy.criadoEm = Date.now();
      return run(['marcadores'], 'readwrite', function (tx) {
        return reqPromise(tx.objectStore('marcadores').add(copy));
      }).then(function (id) { b.id = id; return id; });
    },

    deleteBookmark: function (id) {
      id = Number(id); // chave numérica: "3" (dataset) não apaga o id 3
      if (!isFinite(id)) return Promise.resolve(false);
      return run(['marcadores'], 'readwrite', function (tx) {
        tx.objectStore('marcadores').delete(id);
      }).then(function () { return true; });
    },

    /* Cache de metadados: positivo é permanente, negativo vale 30 dias
       (quem decide o prazo é o Metadata, em importer.js). */
    cacheGet: function (key) {
      return run(['cacheMetadados'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('cacheMetadados').get(key));
      }).then(function (row) {
        if (!row) return null;
        return {
          payload: row.payload === undefined ? null : row.payload,
          negative: !!row.negative,
          createdAt: row.createdAt || 0
        };
      }).catch(function () { return null; });
    },

    cachePut: function (key, payload, negative) {
      return run(['cacheMetadados'], 'readwrite', function (tx) {
        tx.objectStore('cacheMetadados').put({
          key: key,
          payload: payload === undefined ? null : payload,
          negative: !!negative,
          createdAt: Date.now()
        });
      }).then(function () { return true; }).catch(function () { return false; });
    },

    addListeningSeconds: function (dia, segundos) {
      var day = normalizeDay(dia);
      var add = Math.max(0, Math.round(Number(segundos) || 0));
      if (!day || !add) return Promise.resolve(0);
      return run(['estatisticas'], 'readwrite', function (tx) {
        var store = tx.objectStore('estatisticas');
        return reqPromise(store.get(day)).then(function (row) {
          var total = (row ? row.segundos || 0 : 0) + add;
          store.put({ dia: day, segundos: total });
          return total;
        });
      });
    },

    // Mescla estatísticas de backup pelo MAIOR valor do dia (reimportar
    // o mesmo backup não dobra o tempo ouvido).
    mergeListeningSeconds: function (dia, segundos) {
      var day = normalizeDay(dia);
      var value = Math.max(0, Math.round(Number(segundos) || 0));
      if (!day || !value) return Promise.resolve(0);
      return run(['estatisticas'], 'readwrite', function (tx) {
        var store = tx.objectStore('estatisticas');
        return reqPromise(store.get(day)).then(function (row) {
          var total = Math.max(row ? row.segundos || 0 : 0, value);
          store.put({ dia: day, segundos: total });
          return total;
        });
      });
    },

    listeningSecondsSince: function (dia) {
      var day = normalizeDay(dia);
      return run(['estatisticas'], 'readonly', function (tx) {
        return reqPromise(
          tx.objectStore('estatisticas').getAll(IDBKeyRange.lowerBound(day))
        );
      }).then(function (rows) {
        return (rows || []).reduce(function (sum, r) { return sum + (r.segundos || 0); }, 0);
      });
    },

    /* Arquivo original (v2): guardado na importação para o backup
       opcional no Drive salvar SÓ o livro. Livro antigo, importado
       antes disto, não tem original — a interface oferece anexar. */
    putOriginal: function (livroId, meta, blob) {
      livroId = numericId(livroId);
      var row = Object.assign({}, meta || {}, { livroId: livroId });
      return run(['originais', 'originaisArquivo'], 'readwrite', function (tx) {
        tx.objectStore('originais').put(row);
        if (blob) tx.objectStore('originaisArquivo').put({ livroId: livroId, blob: blob });
      }).then(function () { return row; });
    },
    updateOriginalMeta: function (livroId, patch) {
      livroId = numericId(livroId);
      return run(['originais'], 'readwrite', function (tx) {
        var store = tx.objectStore('originais');
        return reqPromise(store.get(livroId)).then(function (row) {
          if (!row) return null;
          var next = Object.assign({}, row, patch || {}, { livroId: livroId });
          store.put(next);
          return next;
        });
      });
    },
    getOriginalMeta: function (livroId) {
      livroId = numericId(livroId);
      return run(['originais'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('originais').get(livroId));
      }).then(function (row) { return row || null; });
    },
    getOriginalBlob: function (livroId) {
      livroId = numericId(livroId);
      return run(['originaisArquivo'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('originaisArquivo').get(livroId));
      }).then(function (row) { return row && row.blob ? row.blob : null; });
    },
    allOriginalMeta: function () {
      return run(['originais'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('originais').getAll());
      }).then(function (rows) { return rows || []; });
    },
    deleteOriginal: function (livroId) {
      livroId = numericId(livroId);
      return run(['originais', 'originaisArquivo'], 'readwrite', function (tx) {
        tx.objectStore('originais').delete(livroId);
        tx.objectStore('originaisArquivo').delete(livroId);
      }).then(function () { return true; });
    },

    /* Foto de perfil (v3): blob já recortado/comprimido pela
       interface. Fica neste aparelho; com Drive conectado, a cópia
       principal vai para a pasta escolhida pela pessoa. */
    getProfilePhoto: function () {
      return run(['perfil'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('perfil').get('foto'));
      }).then(function (row) { return row && row.blob ? row.blob : null; })
        .catch(function () { return null; });
    },
    putProfilePhoto: function (blob) {
      return run(['perfil'], 'readwrite', function (tx) {
        tx.objectStore('perfil').put({ chave: 'foto', blob: blob, atualizadoEm: Date.now() });
      }).then(function () { return true; });
    },
    deleteProfilePhoto: function () {
      return run(['perfil'], 'readwrite', function (tx) {
        tx.objectStore('perfil').delete('foto');
      }).then(function () { return true; }).catch(function () { return false; });
    },

    // Todas as estatísticas locais (para sincronizar com a conta).
    allListeningSeconds: function () {
      return run(['estatisticas'], 'readonly', function (tx) {
        return reqPromise(tx.objectStore('estatisticas').getAll());
      }).then(function (rows) { return rows || []; });
    },

    /* Backup completo em JSON (capas viram base64, sem os dados da
       conta). É o arquivo que você guarda onde quiser; nada é
       enviado para servidor. */
    exportJson: function () {
      return Promise.all([
        DB.allBooks(),
        run(['capitulos'], 'readonly', function (tx) {
          return reqPromise(tx.objectStore('capitulos').getAll());
        }),
        run(['marcadores'], 'readonly', function (tx) {
          return reqPromise(tx.objectStore('marcadores').getAll());
        }),
        run(['estatisticas'], 'readonly', function (tx) {
          return reqPromise(tx.objectStore('estatisticas').getAll());
        })
      ]).then(function (parts) {
        var books = parts[0];
        return Promise.all(books.map(function (book) {
          var copy = Object.assign({}, book);
          // Registro antigo com capaUrl remota de host desconhecido
          // não viaja no backup (conhecido/data: fica só como
          // registro; a interface nunca exibe hotlink).
          copy.capaUrl = safeCoverUrl(copy.capaUrl);
          if (copy.capaBlob && typeof copy.capaBlob.arrayBuffer === 'function') {
            return blobToBase64(copy.capaBlob).then(function (enc) {
              copy.capaBlob = enc;
              return copy;
            });
          }
          copy.capaBlob = null;
          return copy;
        })).then(function (encodedBooks) {
          // Backup NÃO leva a conta (nome/e-mail/foto/expiração da
          // sessão): só os ajustes. Na importação, a conta atual é
          // mantida de qualquer forma.
          var configuracoes = Settings.load();
          delete configuracoes.conta;
          return JSON.stringify({
            app: 'audiolivros',
            versao: 1,
            exportadoEm: new Date().toISOString(),
            configuracoes: configuracoes,
            livros: encodedBooks,
            capitulos: parts[1] || [],
            marcadores: parts[2] || [],
            estatisticas: parts[3] || []
          });
        });
      });
    },

    /* Importa um backup exportJson mesclando com a biblioteca atual:
       cada livro entra com id novo (capítulos/marcadores remapeados),
       então importar duas vezes DUPLICA os livros (a interface avisa).
       Configurações são restauradas (conta atual mantida) e as
       estatísticas mesclam pelo maior valor de cada dia, sem dobrar.
       O backup contém o texto completo dos livros, sem criptografia.
       Resolve com a quantidade de livros importados. */
    importJson: function (json) {
      var data;
      try {
        data = typeof json === 'string' ? JSON.parse(json) : json;
      } catch (e) {
        return Promise.reject(new Error('Arquivo de backup inválido (não é JSON).'));
      }
      if (!data || !Array.isArray(data.livros)) {
        return Promise.reject(new Error('Arquivo de backup inválido (sem a lista de livros).'));
      }
      /* Tetos anti-backup-monstro: arquivo adulterado não enche o
         IndexedDB nem trava a aba com milhões de frases. */
      var capitulosBrutos = Array.isArray(data.capitulos) ? data.capitulos : [];
      var marcadoresBrutos = Array.isArray(data.marcadores) ? data.marcadores : [];
      var totalFrases = 0, totalChars = 0;
      capitulosBrutos.forEach(function (ch) {
        var frases = ch && Array.isArray(ch.frases) ? ch.frases : [];
        totalFrases += frases.length;
        frases.forEach(function (f) { totalChars += String(f || '').length; });
      });
      if (data.livros.length > 500 || capitulosBrutos.length > 20000 ||
          marcadoresBrutos.length > 20000 || totalFrases > 2000000 ||
          totalChars > 200 * 1000 * 1000) {
        return Promise.reject(new Error(
          'Backup grande demais para importar aqui (limite de 500 livros).'));
      }
      function textoCurto(v, max) { return String(v == null ? '' : v).slice(0, max); }
      function sanearLivro(raw) {
        var book = {};
        ['titulo', 'autor', 'isbn', 'sinopse', 'serie', 'editora', 'colecao',
         'formato', 'vozId'].forEach(function (k) {
          book[k] = textoCurto(raw[k], k === 'sinopse' ? 5000 : 300);
        });
        book.numeroSerie = clampNum(raw.numeroSerie, 0, 10000, 0) || '';
        book.ano = clampNum(raw.ano, 0, 3000, 0) || '';
        book.paginas = Math.round(clampNum(raw.paginas, 0, 100000, 0));
        book.status = ['QUERO_OUVIR', 'OUVINDO', 'OUVIDO'].indexOf(raw.status) >= 0
          ? raw.status : 'QUERO_OUVIR';
        book.velocidade = clampNum(raw.velocidade, 0.5, 3, 1);
        book.capituloAtual = Math.round(clampNum(raw.capituloAtual, 0, 100000, 0));
        book.fraseAtual = Math.round(clampNum(raw.fraseAtual, 0, 1000000, 0));
        book.totalFrases = Math.round(clampNum(raw.totalFrases, 0, 2000000, 0));
        book.totalCapitulos = Math.round(clampNum(raw.totalCapitulos, 0, 20000, 0));
        book.adicionadoEm = clampNum(raw.adicionadoEm, 0, Date.now(), Date.now());
        book.ultimoPlay = clampNum(raw.ultimoPlay, 0, Date.now(), 0);
        book.duracaoEstimadaMs = clampNum(raw.duracaoEstimadaMs, 0, 1e12, 0);
        book.corCapa = /^#[0-9a-f]{6}$/i.test(String(raw.corCapa || ''))
          ? raw.corCapa : '';
        // Seções fora da história: modo e escolhas por livro viajam
        // no backup (validados; valor inventado não entra).
        book.modoSecoes = ['recomendada', 'tudo'].indexOf(raw.modoSecoes) >= 0
          ? raw.modoSecoes : null;
        book.secoesEscolhas = A.Secoes
          ? A.Secoes.sanitizarEscolhas(raw.secoesEscolhas) : {};
        var ponto = raw.pontoLeitura && typeof raw.pontoLeitura === 'object'
          ? raw.pontoLeitura : null;
        book.pontoLeitura = ponto ? {
          capitulo: Math.round(clampNum(ponto.capitulo, 0, 20000, 0)),
          frase: Math.round(clampNum(ponto.frase, 0, 1000000, 0)),
          atualizadoEm: clampNum(ponto.atualizadoEm, 0, Date.now(), 0)
        } : null;
        return book;
      }
      var chaptersByBook = {};
      capitulosBrutos.forEach(function (ch) {
        if (!ch || typeof ch !== 'object') return;
        (chaptersByBook[ch.livroId] = chaptersByBook[ch.livroId] || []).push({
          indice: Math.round(clampNum(ch.indice, 0, 20000, 0)),
          titulo: textoCurto(ch.titulo, 300),
          frases: (Array.isArray(ch.frases) ? ch.frases : [])
            .map(function (f) { return textoCurto(f, 20000); }),
          secao: A.Secoes ? A.Secoes.sanitizarSecao(ch.secao) : null
        });
      });
      var bookmarksByBook = {};
      marcadoresBrutos.forEach(function (b) {
        if (!b || typeof b !== 'object') return;
        (bookmarksByBook[b.livroId] = bookmarksByBook[b.livroId] || []).push({
          capitulo: Math.round(clampNum(b.capitulo, 0, 20000, 0)),
          frase: Math.round(clampNum(b.frase, 0, 1000000, 0)),
          nota: textoCurto(b.nota, 1000),
          trecho: textoCurto(b.trecho, 2000),
          criadoEm: clampNum(b.criadoEm, 0, Date.now(), Date.now())
        });
      });

      var count = 0;
      var chain = Promise.resolve();
      data.livros.forEach(function (rawBruto) {
        chain = chain.then(function () {
          var raw = rawBruto && typeof rawBruto === 'object' ? rawBruto : {};
          var book = sanearLivro(raw);
          var oldId = raw.id;
          if (raw.capaBlob && raw.capaBlob.__blob &&
              typeof raw.capaBlob.base64 === 'string' &&
              raw.capaBlob.base64.length <= 14 * 1024 * 1024) {
            try { book.capaBlob = base64ToBlob(raw.capaBlob); }
            catch (e) { book.capaBlob = null; }
          } else {
            book.capaBlob = null;
          }
          book.capaUrl = safeCoverUrl(raw.capaUrl);
          var validateCover = book.capaBlob
            ? book.capaBlob.slice(0, 16).arrayBuffer().then(function (buf) {
                var type = imageTypeFromBytes(new Uint8Array(buf));
                if (!type || book.capaBlob.size > 10 * 1024 * 1024) book.capaBlob = null;
                else if (book.capaBlob.type !== type) {
                  book.capaBlob = new Blob([book.capaBlob], { type: type });
                }
              }).catch(function () { book.capaBlob = null; })
            : Promise.resolve();
          return validateCover.then(function () { return DB.putBook(book); }).then(function (newId) {
            count++;
            var chapters = (chaptersByBook[oldId] || [])
              .slice()
              .sort(function (a, b) { return a.indice - b.indice; })
              .slice(0, 5000);
            var jobs = [DB.putChapters(newId, chapters)];
            (bookmarksByBook[oldId] || []).slice(0, 5000).forEach(function (b) {
              jobs.push(DB.addBookmark(Object.assign({}, b, { livroId: newId })));
            });
            return Promise.all(jobs);
          });
        });
      });
      return chain.then(function () {
        if (data.configuracoes && typeof data.configuracoes === 'object') {
          var atuais = Settings.load();
          var restored = sanearSettings(
            mergeSettings(DEFAULT_SETTINGS, data.configuracoes));
          restored.conta = atuais.conta;
          /* Consentimento NÃO viaja no backup: importar arquivo de
             outra pessoa/aparelho não liga voz online nem
             processamento rápido sem a pessoa concordar aqui. */
          restored.vozOnlinePermitida = atuais.vozOnlinePermitida;
          restored.processamentoRapidoOnline = atuais.processamentoRapidoOnline;
          Settings.save(restored);
        }
        var stats = (Array.isArray(data.estatisticas) ? data.estatisticas : [])
          .slice(0, 4000)
          .filter(function (row) {
            return row && /^\d{4}-\d{2}-\d{2}$/.test(String(row.dia || ''));
          });
        return Promise.all(stats.map(function (row) {
          return DB.mergeListeningSeconds(row.dia,
            clampNum(row.segundos, 0, 86400, 0));
        })).then(function () { return count; });
      });
    }
  };

  A.DB = DB;
  A.Settings = Settings;
  A.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
})();
