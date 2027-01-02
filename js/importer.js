/*
 * Audiolivros (site) — importação de EPUB/PDF, texto e metadados.
 *
 * EPUB: leitor ZIP próprio no navegador (DataView + DecompressionStream),
 * sem biblioteca e sem enviar o arquivo para lugar nenhum.
 * PDF: PDF.js oficial da Mozilla via CDN pinada (só o código da biblioteca
 * vem da CDN; o PDF é lido localmente e nunca sai do navegador).
 * Metadados: BrasilAPI + Open Library — só ISBN ou título+autor saem do
 * navegador, com fila serial, espaçamento e cache (positivo permanente,
 * negativo 30 dias). Quem chama SEMPRE pergunta a você antes de aplicar.
 *
 * Define window.Audiolivros.Text, .Importer e .Metadata.
 * Depende de data.js (DB) carregado antes.
 */
(function () {
  'use strict';

  var A = (window.Audiolivros = window.Audiolivros || {});

  /* ================================================================== *
   * Text
   * ================================================================== */

  // Chave de comparação: sem acento, minúscula, só letras/números/espaço.
  function foldKey(s) {
    return String(s == null ? '' : s)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  // ISBN-10/13 válido (com dígito verificador) ou '' se inválido.
  function normalizeIsbn(s) {
    var digits = String(s == null ? '' : s).replace(/[^0-9xX]/g, '').toUpperCase();
    if (digits.length === 13 && /^97[89]/.test(digits)) {
      var sum13 = 0;
      for (var i = 0; i < 12; i++) sum13 += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
      var check13 = (10 - (sum13 % 10)) % 10;
      return check13 === Number(digits[12]) ? digits : '';
    }
    if (digits.length === 10) {
      var sum10 = 0;
      for (var j = 0; j < 9; j++) sum10 += Number(digits[j]) * (10 - j);
      var rest = (11 - (sum10 % 11)) % 11;
      var last = digits[9] === 'X' ? 10 : Number(digits[9]);
      return rest === last ? digits : '';
    }
    return '';
  }

  // Procura um ISBN válido no texto (preferindo o que vem depois de "ISBN").
  function findIsbn(texto) {
    var text = String(texto || '');
    var labeled = /ISBN(?:-1[03])?\s*:?\s*([0-9][0-9\- ]{8,16}[0-9xX])/gi;
    var m;
    while ((m = labeled.exec(text)) !== null) {
      var found = normalizeIsbn(m[1]);
      if (found) return found;
    }
    var bare = /\b97[89](?:[-\s]?\d){10}\b/g;
    while ((m = bare.exec(text)) !== null) {
      var found13 = normalizeIsbn(m[0]);
      if (found13) return found13;
    }
    return '';
  }

  // Abreviações pt-BR que terminam em ponto mas não encerram frase.
  var ABBREVIATIONS = {};
  ('dr dra drs sra sras sr srs prof profa profs etc ex p pp cap caps vol vols ' +
   'ed eds fig figs obs aprox av gen cel pe d sta sto jr ltda cia no art arts ' +
   'min max unid dept depto gov pres sen dep ver eng arq adv med vet enf ' +
   'ilmo ilma exmo exma v exa s a e i e vs cf apud ibid op cit loc trad org ' +
   'coord rev ampl atualiz jan fev mar abr mai jun jul ago set out nov dez ' +
   'seg ter qua qui sex sab dom tel cel ramal fl fls pag pags sec secs'
  ).split(' ').forEach(function (w) { ABBREVIATIONS[w] = true; });

  var MAX_SENTENCE_CHARS = 420;

  function isUpper(ch) { return !!ch && ch === ch.toUpperCase() && ch !== ch.toLowerCase(); }
  function isLower(ch) { return !!ch && ch === ch.toLowerCase() && ch !== ch.toUpperCase(); }
  function isDigit(ch) { return ch >= '0' && ch <= '9'; }

  // Divide um parágrafo em frases respeitando abreviações, decimais,
  // reticências, iniciais e pontuação de fechamento (aspas/parênteses).
  function splitParagraph(paragraph, out) {
    var text = paragraph.replace(/\s+/g, ' ').trim();
    if (!text) return;
    var start = 0;
    var i = 0;
    var n = text.length;

    function push(end) {
      var sentence = text.slice(start, end).trim();
      if (sentence) out.push(sentence);
      start = end;
      while (start < n && text[start] === ' ') start++;
      i = start;
    }

    while (i < n) {
      var ch = text[i];
      if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== '…') { i++; continue; }

      // Reticências: "..." ou "…" — só encerram se vier maiúscula depois.
      if (ch === '…' || (ch === '.' && text[i + 1] === '.' && text[i + 2] === '.')) {
        var dotsEnd = ch === '…' ? i + 1 : i + 3;
        var afterDots = skipClosers(text, dotsEnd);
        var nextDots = nextNonSpace(text, afterDots);
        if (nextDots >= n || isUpper(text[nextDots]) || text[nextDots] === '—' || text[nextDots] === '-') {
          push(afterDots);
        } else {
          i = dotsEnd;
        }
        continue;
      }

      if (ch === '.') {
        var prev = text[i - 1] || '';
        var next = text[i + 1] || '';
        // Decimal / milhar: 3.14, 1.000, 10.30
        if (isDigit(prev) && isDigit(next)) { i++; continue; }
        // Domínio/arquivo sem espaço depois do ponto: exemplo.com
        if (next && next !== ' ' && !isUpper(next)) { i++; continue; }
        // Palavra antes do ponto
        var wordStart = i - 1;
        while (wordStart >= 0 && /[A-Za-zÀ-ÿ]/.test(text[wordStart])) wordStart--;
        var word = text.slice(wordStart + 1, i);
        var folded = foldKey(word);
        // Abreviação conhecida: Dr. Sra. etc. p. ex.
        if (ABBREVIATIONS[folded]) { i++; continue; }
        // Inicial de nome: J. R. R. Tolkien
        if (word.length === 1 && isUpper(word)) { i++; continue; }
        // Número ordinal/abreviado colado: "1." no início de item vira frase
        // só se houver texto antes; aqui deixa o fluxo normal decidir.
      }

      // Sequência de pontuação: "?!", "!!", ".\"" etc.
      var end = i + 1;
      while (end < n && (text[end] === '!' || text[end] === '?')) end++;
      end = skipClosers(text, end);
      var nextIdx = nextNonSpace(text, end);
      if (nextIdx >= n) { push(end); break; }
      var nextCh = text[nextIdx];
      // Travessão seguido de minúscula é fala continuando ("— Venha! — disse ele").
      var dashContinuation = (nextCh === '—' || nextCh === '–') &&
        isLower(text[nextNonSpace(text, nextIdx + 1)] || '');
      // Nova frase começa com maiúscula, número, travessão, aspas ou parêntese.
      if (!dashContinuation &&
          (isUpper(nextCh) || isDigit(nextCh) || nextCh === '—' || nextCh === '–' ||
           nextCh === '"' || nextCh === '“' || nextCh === '«' || nextCh === '(')) {
        push(end);
      } else if (ch === '!' || ch === '?') {
        // "— Venha! — disse ele." continua na mesma frase (minúscula depois).
        i = end;
      } else {
        i = end;
      }
    }
    if (start < n) push(n);
  }

  function skipClosers(text, i) {
    while (i < text.length && '"”’\')»]'.indexOf(text[i]) !== -1) i++;
    return i;
  }
  function nextNonSpace(text, i) {
    while (i < text.length && text[i] === ' ') i++;
    return i;
  }

  // Frase muito longa quebra a voz: corta no ; ou , mais perto do meio.
  function splitLong(sentence, out) {
    if (sentence.length <= MAX_SENTENCE_CHARS) { out.push(sentence); return; }
    var mid = Math.floor(sentence.length / 2);
    var cut = -1;
    ['; ', ', ', ' — ', ' e ', ' mas '].forEach(function (sep) {
      if (cut !== -1) return;
      var before = sentence.lastIndexOf(sep, mid);
      var after = sentence.indexOf(sep, mid);
      var cand = before > 80 ? before + sep.length - 1 : (after > 0 ? after + sep.length - 1 : -1);
      if (cand > 80 && cand < sentence.length - 40) cut = cand;
    });
    if (cut === -1) { out.push(sentence); return; }
    splitLong(sentence.slice(0, cut + 1).trim(), out);
    splitLong(sentence.slice(cut + 1).trim(), out);
  }

  function splitSentences(texto) {
    var text = String(texto || '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u00a0\u2000-\u200b\ufeff]/g, ' ');
    var raw = [];
    text.split(/\n\s*\n/).forEach(function (paragraph) {
      // Linhas soltas de diálogo (travessão) viram frases próprias.
      paragraph.split('\n').forEach(function (line) {
        var trimmed = line.trim();
        if (!trimmed) return;
        if (/^[—–-]\s/.test(trimmed) && raw.length && !/[.!?…]["”’']?$/.test(raw[raw.length - 1])) {
          splitParagraph(trimmed, raw);
        } else {
          splitParagraph(trimmed, raw);
        }
      });
    });
    // Junta fragmentos minúsculos (sobra de pontuação) à frase anterior.
    var merged = [];
    raw.forEach(function (s) {
      if (merged.length && s.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').length < 2) {
        merged[merged.length - 1] += ' ' + s;
      } else {
        merged.push(s);
      }
    });
    var out = [];
    merged.forEach(function (s) { splitLong(s, out); });
    return out;
  }

  var SPEECH_EXPANSIONS = [
    [/\bDr\./g, 'Doutor'], [/\bDra\./g, 'Doutora'],
    [/\bSr\./g, 'Senhor'], [/\bSra\./g, 'Senhora'], [/\bSrs\./g, 'Senhores'],
    [/\bProf\./g, 'Professor'], [/\bProfa\./g, 'Professora'],
    [/\betc\./gi, 'etcétera'], [/\bp\.\s*ex\./gi, 'por exemplo'],
    [/\bAv\./g, 'Avenida'], [/\bPe\./g, 'Padre'],
    [/\bSta\./g, 'Santa'], [/\bSto\./g, 'Santo'],
    [/R\$\s*([\d.,]+)/g, '$1 reais'], [/US\$\s*([\d.,]+)/g, '$1 dólares'],
    [/(\d)\s*%/g, '$1 por cento'],
    [/(\d)\s*º/g, '$1º'], [/(\d)\s*ª/g, '$1ª'],
    [/\bkm\/h\b/gi, 'quilômetros por hora'],
    [/\bkm\b/gi, 'quilômetros'], [/\bkg\b/gi, 'quilos'],
    [/\bmin\b/gi, 'minutos'], [/\bseg\b/gi, 'segundos']
  ];

  // Prepara a frase para a voz: expande abreviações, tira marcação e
  // símbolos que a voz leria errado. O texto exibido continua o original.
  function normalizeForSpeech(frase) {
    var text = String(frase || '');
    text = text.replace(/https?:\/\/\S+/gi, 'link');
    text = text.replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, 'e-mail');
    SPEECH_EXPANSIONS.forEach(function (pair) { text = text.replace(pair[0], pair[1]); });
    text = text
      .replace(/[*_#`~^|<>[\]{}]/g, ' ')
      .replace(/\s*[—–]\s*/g, ', ')
      .replace(/["“”«»]/g, '')
      .replace(/\.{3,}/g, '…')
      .replace(/\s+/g, ' ')
      .replace(/\s+([,.;:!?…])/g, '$1')
      .replace(/,\s*,/g, ',')
      .trim();
    if (text && !/[.!?…]$/.test(text)) text += '.';
    return text;
  }

  var BLOCK_TAGS = 'p,div,section,article,header,footer,main,nav,aside,li,ul,ol,' +
    'h1,h2,h3,h4,h5,h6,blockquote,pre,table,tr,figure,figcaption,hr';

  // HTML -> texto sem executar script: DOMParser cria documento inerte
  // (script não roda, imagem não carrega) e removemos o que não é leitura.
  function htmlToText(html) {
    var source = String(html || '');
    if (typeof DOMParser === 'undefined') {
      return source
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
        .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n\s*\n\s*\n+/g, '\n\n')
        .trim();
    }
    var doc = new DOMParser().parseFromString(source, 'text/html');
    doc.querySelectorAll('script,style,noscript,iframe,object,embed,form,button,' +
      'input,select,textarea,svg,canvas,video,audio,head,title,meta,link')
      .forEach(function (el) { el.remove(); });
    doc.querySelectorAll('br').forEach(function (el) {
      el.replaceWith(doc.createTextNode('\n'));
    });
    doc.querySelectorAll(BLOCK_TAGS).forEach(function (el) {
      el.appendChild(doc.createTextNode('\n\n'));
    });
    var text = (doc.body ? doc.body.textContent : doc.documentElement.textContent) || '';
    return text
      .replace(/[\u00a0\u2000-\u200b\ufeff]/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/ ?\n ?/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  var Text = {
    splitSentences: splitSentences,
    normalizeForSpeech: normalizeForSpeech,
    foldKey: foldKey,
    normalizeIsbn: normalizeIsbn,
    findIsbn: findIsbn,
    htmlToText: htmlToText
  };

  /* ================================================================== *
   * ZIP (leitura) — limites anti zip-bomb iguais aos do app Android
   * ================================================================== */
  var MAX_ENTRIES = 10000;
  var MAX_ENTRY_BYTES = 64 * 1024 * 1024;    // por entrada lida
  var MAX_TOTAL_BYTES = 512 * 1024 * 1024;   // soma do que lemos
  var MAX_COVER_BYTES = 10 * 1024 * 1024;
  var TINY_CHAPTER_CHARS = 200;
  var MAX_SENTENCES = 300000; // teto de frases por livro (memória do navegador)

  function ZipReader(buffer) {
    this.view = new DataView(buffer);
    this.bytes = new Uint8Array(buffer);
    this.entries = new Map();
    this.totalRead = 0;
    this.parseCentralDirectory();
  }

  ZipReader.prototype.parseCentralDirectory = function () {
    var view = this.view;
    var len = view.byteLength;
    // EOCD: procura a assinatura do fim para o começo (comentário até 64KB).
    var eocd = -1;
    var minPos = Math.max(0, len - 22 - 65536);
    for (var i = len - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd === -1) throw new Error('Arquivo inválido: não é um EPUB (ZIP) legível.');
    var count = view.getUint16(eocd + 10, true);
    var offset = view.getUint32(eocd + 16, true);
    if (count > MAX_ENTRIES) throw new Error('EPUB com arquivos demais por dentro; não vou abrir por segurança.');
    var decoder = new TextDecoder('utf-8');
    for (var n = 0; n < count; n++) {
      if (offset + 46 > len || view.getUint32(offset, true) !== 0x02014b50) break;
      var method = view.getUint16(offset + 10, true);
      var compSize = view.getUint32(offset + 20, true);
      var uncompSize = view.getUint32(offset + 24, true);
      var nameLen = view.getUint16(offset + 28, true);
      var extraLen = view.getUint16(offset + 30, true);
      var commentLen = view.getUint16(offset + 32, true);
      var localOffset = view.getUint32(offset + 42, true);
      var name = decoder.decode(this.bytes.subarray(offset + 46, offset + 46 + nameLen));
      // ZIP64 não é suportado: tamanhos 0xFFFFFFFF indicam arquivo gigante.
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new Error('EPUB grande demais para abrir no navegador.');
      }
      this.entries.set(name.replace(/\\/g, '/'), {
        method: method, compSize: compSize, uncompSize: uncompSize, localOffset: localOffset
      });
      offset += 46 + nameLen + extraLen + commentLen;
    }
  };

  ZipReader.prototype.has = function (name) { return this.entries.has(name); };

  ZipReader.prototype.read = function (name, maxBytes) {
    var entry = this.entries.get(name);
    if (!entry) return Promise.resolve(null);
    var limit = Math.min(maxBytes || MAX_ENTRY_BYTES, MAX_ENTRY_BYTES);
    if (entry.uncompSize > limit) {
      return Promise.reject(new Error('Parte do EPUB grande demais; não vou abrir por segurança.'));
    }
    // Razão de compressão absurda = provável zip-bomb.
    if (entry.uncompSize > 10 * 1024 * 1024 && entry.compSize > 0 &&
        entry.uncompSize / entry.compSize > 200) {
      return Promise.reject(new Error('EPUB suspeito (compressão exagerada); não vou abrir por segurança.'));
    }
    var view = this.view;
    var off = entry.localOffset;
    if (off + 30 > view.byteLength || view.getUint32(off, true) !== 0x04034b50) {
      return Promise.reject(new Error('EPUB danificado por dentro.'));
    }
    var nameLen = view.getUint16(off + 26, true);
    var extraLen = view.getUint16(off + 28, true);
    var dataStart = off + 30 + nameLen + extraLen;
    if (dataStart + entry.compSize > view.byteLength) {
      return Promise.reject(new Error('EPUB danificado por dentro (parte cortada).'));
    }
    var data = this.bytes.subarray(dataStart, dataStart + entry.compSize);
    var self = this;
    // Conta o tamanho REAL lido (o declarado no ZIP pode mentir).
    function accountReal(realBytes) {
      self.totalRead += realBytes;
      if (realBytes > limit || self.totalRead > MAX_TOTAL_BYTES) {
        throw new Error('Parte do EPUB grande demais; não vou abrir por segurança.');
      }
    }
    if (entry.method === 0) {
      // Sem compressão, tamanho real = bytes presentes no arquivo.
      if (entry.compSize !== entry.uncompSize) {
        return Promise.reject(new Error('EPUB danificado por dentro (tamanhos não batem).'));
      }
      try { accountReal(data.length); } catch (e) { return Promise.reject(e); }
      return Promise.resolve(new Uint8Array(data));
    }
    if (entry.method === 8) {
      if (typeof DecompressionStream === 'undefined') {
        return Promise.reject(new Error('Este navegador não sabe descomprimir EPUB. Tente no Chrome/Edge atualizados.'));
      }
      var stream = new Blob([data]).stream()
        .pipeThrough(new DecompressionStream('deflate-raw'));
      // Lê em pedaços e para assim que o tamanho real passa do limite
      // (não espera inflar um zip-bomb inteiro na memória).
      var reader = stream.getReader();
      var chunks = [];
      var realTotal = 0;
      var pump = function () {
        return reader.read().then(function (part) {
          if (part.done) {
            accountReal(realTotal);
            var out = new Uint8Array(realTotal);
            var pos = 0;
            chunks.forEach(function (c) { out.set(c, pos); pos += c.length; });
            return out;
          }
          realTotal += part.value.length;
          if (realTotal > limit || self.totalRead + realTotal > MAX_TOTAL_BYTES) {
            try { reader.cancel(); } catch (e) {}
            throw new Error('Parte do EPUB grande demais; não vou abrir por segurança.');
          }
          chunks.push(part.value);
          return pump();
        });
      };
      return pump();
    }
    return Promise.reject(new Error('EPUB com compressão não suportada (método ' + entry.method + ').'));
  };

  ZipReader.prototype.readText = function (name, maxBytes) {
    return this.read(name, maxBytes).then(function (bytes) {
      return bytes ? new TextDecoder('utf-8').decode(bytes) : null;
    });
  };

  // Resolve href relativo à pasta base, sem escapar da raiz do ZIP.
  function resolvePath(baseDir, href) {
    var clean = String(href || '').split('#')[0].split('?')[0];
    try { clean = decodeURIComponent(clean); } catch (e) { /* mantém como está */ }
    var parts = (clean.charAt(0) === '/' ? [] : baseDir.split('/').filter(Boolean));
    clean.split('/').forEach(function (part) {
      if (!part || part === '.') return;
      if (part === '..') { parts.pop(); return; }
      parts.push(part);
    });
    return parts.join('/');
  }

  function dirOf(path) {
    var idx = path.lastIndexOf('/');
    return idx === -1 ? '' : path.slice(0, idx);
  }

  function parseXml(xml) {
    var doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) return null;
    return doc;
  }

  // Busca por nome local, ignorando namespace (dc:title, opf:meta...).
  function byLocalName(root, local) {
    var found = [];
    var wanted = local.toLowerCase();
    var all = root.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      if ((all[i].localName || '').toLowerCase() === wanted) found.push(all[i]);
    }
    return found;
  }
  function firstText(root, local) {
    var els = byLocalName(root, local);
    for (var i = 0; i < els.length; i++) {
      var t = (els[i].textContent || '').trim();
      if (t) return t;
    }
    return '';
  }

  /* ================================================================== *
   * EPUB
   * ================================================================== */
  var FONT_OBFUSCATION = [
    'http://www.idpf.org/2008/embedding',
    'http://ns.adobe.com/pdf/enc#RC'
  ];

  function parseEpub(file) {
    return file.arrayBuffer().then(function (buffer) {
      var zip = new ZipReader(buffer);

      // DRM: rights.xml (Adobe), licença LCP (Readium) ou encryption.xml
      // com algoritmo que não seja ofuscação de fonte. encryption.xml
      // ilegível NÃO passa mudo: tratamos como protegido.
      var DRM_MSG = 'Este EPUB é protegido (DRM) e não pode ser aberto aqui. ' +
        'Use uma cópia sem proteção, como as de lojas que vendem EPUB livre.';
      var entryNames = Array.from(zip.entries.keys()).map(function (n) { return n.toLowerCase(); });
      var hasRights = entryNames.indexOf('meta-inf/rights.xml') !== -1;
      // encryption.xml também sem depender da caixa do nome no ZIP
      // (meta-inf/ENCRYPTION.XML etc.), igual ao rights.xml acima:
      // acha o nome real da entrada e lê por ele.
      var encryptionEntry = Array.from(zip.entries.keys()).filter(function (n) {
        return n.toLowerCase() === 'meta-inf/encryption.xml';
      })[0] || null;
      var hasLcp = entryNames.some(function (n) {
        return /(^|\/)license\.lcpl$/.test(n) || n.indexOf('lcp') !== -1 && /\.lcpl$/.test(n);
      });
      var drmCheck;
      if (hasRights || hasLcp) {
        drmCheck = Promise.reject(new Error(DRM_MSG));
      } else if (encryptionEntry) {
        drmCheck = zip.readText(encryptionEntry, 1024 * 1024).then(function (xml) {
          var doc = xml ? parseXml(xml) : null;
          var methods = doc ? byLocalName(doc, 'EncryptionMethod') : [];
          if (!doc || !methods.length) {
            throw new Error('Não consegui verificar a proteção deste EPUB ' +
              '(encryption.xml ilegível), então tratei como protegido (DRM) e não abri. ' +
              'Use uma cópia sem proteção.');
          }
          var hasDrm = methods.some(function (el) {
            var algo = el.getAttribute('Algorithm') || '';
            return FONT_OBFUSCATION.indexOf(algo) === -1;
          });
          if (hasDrm) throw new Error(DRM_MSG);
        }, function () {
          throw new Error('Não consegui verificar a proteção deste EPUB ' +
            '(encryption.xml ilegível), então tratei como protegido (DRM) e não abri. ' +
            'Use uma cópia sem proteção.');
        });
      } else {
        drmCheck = Promise.resolve();
      }

      return drmCheck.then(function () {
        return zip.readText('META-INF/container.xml', 1024 * 1024);
      }).then(function (containerXml) {
        if (!containerXml) throw new Error('EPUB inválido: falta o container.xml.');
        var container = parseXml(containerXml);
        var rootfile = container && byLocalName(container, 'rootfile')[0];
        var opfPath = rootfile && rootfile.getAttribute('full-path');
        if (!opfPath) throw new Error('EPUB inválido: não achei o arquivo principal (OPF).');
        return zip.readText(opfPath, 16 * 1024 * 1024).then(function (opfXml) {
          if (!opfXml) throw new Error('EPUB inválido: OPF não encontrado.');
          return readOpf(zip, opfPath, opfXml);
        });
      });
    });
  }

  function readOpf(zip, opfPath, opfXml) {
    var opf = parseXml(opfXml);
    if (!opf) throw new Error('EPUB inválido: OPF ilegível.');
    var baseDir = dirOf(opfPath);

    var titulo = firstText(opf, 'title');
    var autor = byLocalName(opf, 'creator')
      .map(function (el) { return (el.textContent || '').trim(); })
      .filter(Boolean).join(', ');
    var sinopse = htmlToText(firstText(opf, 'description'));
    var editora = firstText(opf, 'publisher');
    var dataRaw = firstText(opf, 'date');
    var anoMatch = dataRaw.match(/\d{4}/);
    var ano = anoMatch ? Number(anoMatch[0]) : 0;

    var isbn = '';
    byLocalName(opf, 'identifier').forEach(function (el) {
      if (isbn) return;
      var scheme = (el.getAttribute('opf:scheme') || el.getAttribute('scheme') || '').toUpperCase();
      var value = (el.textContent || '').trim();
      if (scheme === 'ISBN' || /isbn/i.test(value) || normalizeIsbn(value)) {
        isbn = normalizeIsbn(value.replace(/urn:isbn:/i, '')) || isbn;
      }
    });

    // Série: calibre:series / belongs-to-collection (+ posição).
    var serie = '';
    var numeroSerie = 0;
    byLocalName(opf, 'meta').forEach(function (el) {
      var name = el.getAttribute('name') || '';
      var property = el.getAttribute('property') || '';
      var content = (el.getAttribute('content') || el.textContent || '').trim();
      if (name === 'calibre:series' || property === 'belongs-to-collection') serie = content;
      if (name === 'calibre:series_index' || property === 'group-position') {
        numeroSerie = parseFloat(String(content).replace(',', '.')) || 0;
      }
    });

    // Manifest: id -> {href resolvido, mediaType, properties}
    var manifest = {};
    var coverId = '';
    byLocalName(opf, 'meta').forEach(function (el) {
      if ((el.getAttribute('name') || '') === 'cover') coverId = el.getAttribute('content') || '';
    });
    byLocalName(opf, 'item').forEach(function (el) {
      var id = el.getAttribute('id');
      var href = el.getAttribute('href');
      if (!id || !href) return;
      manifest[id] = {
        path: resolvePath(baseDir, href),
        mediaType: el.getAttribute('media-type') || '',
        properties: el.getAttribute('properties') || ''
      };
    });

    // Spine: ordem de leitura.
    var spineIds = byLocalName(opf, 'itemref')
      .filter(function (el) { return el.getAttribute('linear') !== 'no'; })
      .map(function (el) { return el.getAttribute('idref'); })
      .filter(function (id) { return id && manifest[id]; });
    if (!spineIds.length) throw new Error('EPUB inválido: sem ordem de leitura (spine).');

    // Títulos de capítulo: nav (EPUB3) ou NCX (EPUB2).
    var navItem = Object.keys(manifest).map(function (k) { return manifest[k]; })
      .filter(function (item) { return /\bnav\b/.test(item.properties); })[0];
    var ncxItem = Object.keys(manifest).map(function (k) { return manifest[k]; })
      .filter(function (item) { return item.mediaType === 'application/x-dtbncx+xml'; })[0];

    // Guide do EPUB2 = landmarks de antes: <reference type="toc" href=...>.
    var guideLandmarks = {};
    byLocalName(opf, 'reference').forEach(function (el) {
      var tipo = (el.getAttribute('type') || '').trim();
      var href = el.getAttribute('href');
      if (!tipo || !href) return;
      var path = resolvePath(baseDir, href);
      (guideLandmarks[path] = guideLandmarks[path] || []).push(tipo);
    });

    var titlesPromise = Promise.resolve({ titulos: {}, landmarks: guideLandmarks });
    if (navItem) {
      titlesPromise = zip.readText(navItem.path, 16 * 1024 * 1024).then(function (html) {
        var titles = {};
        var landmarks = {};
        Object.keys(guideLandmarks).forEach(function (k) {
          landmarks[k] = guideLandmarks[k].slice();
        });
        if (!html) return { titulos: titles, landmarks: landmarks };
        var doc = new DOMParser().parseFromString(html, 'text/html');
        var navs = doc.querySelectorAll('nav');
        var toc = null;
        navs.forEach(function (nav) {
          var type = nav.getAttribute('epub:type') || nav.getAttribute('type') || '';
          if (/toc/i.test(type)) toc = nav;
          // Landmarks: cada link carrega o epub:type da seção
          // (toc, bodymatter, dedication...) — sinal estrutural
          // para classificar créditos/sumário/prefácio etc.
          if (/landmarks/i.test(type)) {
            nav.querySelectorAll('a[href]').forEach(function (a) {
              var tipoLink = a.getAttribute('epub:type') || a.getAttribute('type') || '';
              if (!tipoLink) return;
              var path = resolvePath(dirOf(navItem.path), a.getAttribute('href'));
              if (!path) return;
              (landmarks[path] = landmarks[path] || []).push(tipoLink);
            });
          }
        });
        (toc || doc).querySelectorAll('a[href]').forEach(function (a) {
          var path = resolvePath(dirOf(navItem.path), a.getAttribute('href'));
          var label = (a.textContent || '').replace(/\s+/g, ' ').trim();
          if (path && label && !titles[path]) titles[path] = label;
        });
        return { titulos: titles, landmarks: landmarks };
      }).catch(function () { return { titulos: {}, landmarks: guideLandmarks }; });
    } else if (ncxItem) {
      titlesPromise = zip.readText(ncxItem.path, 16 * 1024 * 1024).then(function (xml) {
        var titles = {};
        var doc = xml && parseXml(xml);
        if (!doc) return { titulos: titles, landmarks: guideLandmarks };
        byLocalName(doc, 'navPoint').forEach(function (point) {
          var label = firstText(point, 'text');
          var content = byLocalName(point, 'content')[0];
          var src = content && content.getAttribute('src');
          if (label && src) {
            var path = resolvePath(dirOf(ncxItem.path), src);
            if (!titles[path]) titles[path] = label;
          }
        });
        return { titulos: titles, landmarks: guideLandmarks };
      }).catch(function () { return { titulos: {}, landmarks: guideLandmarks }; });
    }

    // Capa: properties=cover-image, meta cover, ou imagem chamada cover.
    var coverItem = Object.keys(manifest).map(function (k) { return manifest[k]; })
      .filter(function (item) { return /cover-image/.test(item.properties); })[0] ||
      (coverId && manifest[coverId]) ||
      Object.keys(manifest).map(function (k) { return manifest[k]; })
        .filter(function (item) {
          return /^image\//.test(item.mediaType) && /cover|capa/i.test(item.path);
        })[0];
    var coverPromise = coverItem
      ? zip.read(coverItem.path, MAX_COVER_BYTES).then(function (bytes) {
          if (!bytes || !bytes.length) return null;
          var type = coverItem.mediaType && /^image\//.test(coverItem.mediaType)
            ? coverItem.mediaType : 'image/jpeg';
          return new Blob([bytes], { type: type });
        }).catch(function () { return null; })
      : Promise.resolve(null);

    return Promise.all([titlesPromise, coverPromise]).then(function (parts) {
      var titles = parts[0].titulos || {};
      var landmarks = parts[0].landmarks || {};
      var capaBlob = parts[1];
      var chapters = [];
      var chain = Promise.resolve();
      spineIds.forEach(function (id) {
        chain = chain.then(function () {
          var item = manifest[id];
          if (!/xhtml|html|xml/.test(item.mediaType) && !/\.(x?html?|xml)$/i.test(item.path)) return;
          return zip.readText(item.path).then(function (html) {
            if (!html) return;
            var text = htmlToText(html);
            if (!text) return;
            if (!isbn) isbn = findIsbn(text.slice(0, 4000)) || isbn;
            var heading = '';
            var hMatch = html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
            if (hMatch) heading = htmlToText(hMatch[1]).split('\n')[0].trim();
            // epub:type e role DPUB do documento (body/section/div):
            // é o sinal estrutural da seção (toc, dedication...).
            var epubTipos = [];
            var tipoRe = /epub:type\s*=\s*["']([^"']+)["']/gi;
            var tipoMatch;
            while ((tipoMatch = tipoRe.exec(html)) !== null && epubTipos.length < 12) {
              epubTipos.push(tipoMatch[1]);
            }
            var roles = [];
            var roleRe = /\brole\s*=\s*["'](doc-[a-z-]+)["']/gi;
            var roleMatch;
            while ((roleMatch = roleRe.exec(html)) !== null && roles.length < 12) {
              roles.push(roleMatch[1]);
            }
            chapters.push({
              titulo: titles[item.path] || heading || '',
              texto: text,
              epubTipos: epubTipos,
              roles: roles,
              landmarks: landmarks[item.path] || [],
              href: item.path
            });
          });
        });
      });
      return chain.then(function () {
        return finishBook({
          titulo: titulo, autor: autor, isbn: isbn, sinopse: sinopse,
          serie: serie, numeroSerie: numeroSerie, editora: editora,
          ano: ano, paginas: 0, formato: 'EPUB', capaBlob: capaBlob,
          chapters: chapters
        });
      });
    });
  }

  // Classificação de seção (créditos/sumário/prefácio...) de um
  // capítulo bruto, com posição na lista. Sem o módulo (ordem de
  // carga), devolve null e tudo reproduz — nunca pula no escuro.
  function classificarBruto(ch, indice, total) {
    if (!A.Secoes) return null;
    return A.Secoes.classificarCapitulo({
      titulo: ch.titulo || '', texto: ch.texto || '',
      epubTipos: ch.epubTipos, landmarks: ch.landmarks,
      roles: ch.roles, href: ch.href, indice: indice, total: total
    });
  }
  function ehSecaoForaDaHistoria(secao) {
    return !!secao && !secao.protegido && secao.confianca >= 60;
  }

  // Junta fragmentos minúsculos ao vizinho e quebra o texto em
  // frases. Compartilhado entre EPUB e PDF. Seção fora da história
  // (créditos, sumário, dedicatória...) NÃO é fundida ao vizinho:
  // ela vira capítulo próprio, classificável e pulável com aviso —
  // fundir era o que fazia a narração ler créditos/sumário grudados
  // no capítulo 1, sem como pular.
  function finishBook(data) {
    var brutos = (data.chapters || []).filter(function (ch) {
      return String(ch.texto || '').trim();
    });
    var merged = [];
    brutos.forEach(function (ch, idx) {
      var texto = String(ch.texto || '').trim();
      var secao = classificarBruto(ch, idx, brutos.length);
      var anterior = merged[merged.length - 1];
      if (anterior && texto.length < TINY_CHAPTER_CHARS &&
          !ehSecaoForaDaHistoria(secao) && !ehSecaoForaDaHistoria(anterior.secao)) {
        anterior.texto += '\n\n' + texto;
      } else if (anterior && anterior.texto.length < TINY_CHAPTER_CHARS &&
                 !anterior.titulo &&
                 !ehSecaoForaDaHistoria(secao) && !ehSecaoForaDaHistoria(anterior.secao)) {
        anterior.texto += '\n\n' + texto;
        anterior.titulo = ch.titulo || anterior.titulo;
        anterior.epubTipos = ch.epubTipos; anterior.landmarks = ch.landmarks;
        anterior.roles = ch.roles; anterior.href = ch.href;
        anterior.secao = secao;
      } else {
        merged.push({
          titulo: ch.titulo || '', texto: texto,
          epubTipos: ch.epubTipos, landmarks: ch.landmarks,
          roles: ch.roles, href: ch.href, secao: secao
        });
      }
    });
    var capitulos = merged.map(function (ch, i) {
      // Reclassifica com a posição final (a fusão mexe nos índices).
      var secao = classificarBruto(ch, i, merged.length) || ch.secao;
      return {
        titulo: ch.titulo || ('Capítulo ' + (i + 1)),
        frases: splitSentences(ch.texto),
        secao: secao
      };
    }).filter(function (ch) { return ch.frases.length; });

    if (!capitulos.length) {
      throw new Error('Não achei texto para ler neste arquivo.');
    }
    var totalFrases = capitulos.reduce(function (sum, c) { return sum + c.frases.length; }, 0);
    if (totalFrases > MAX_SENTENCES) {
      throw new Error('Livro grande demais para este navegador (frases demais). ' +
        'Tente uma cópia menor ou dividida em partes.');
    }
    var avisos = data.avisos || [];
    if (!data.capaBlob && !avisos.some(function (a) { return /capa/i.test(a); }))
      avisos.push('Sem capa no arquivo; dá para buscar nos metadados.');
    return {
      titulo: data.titulo || 'Sem título',
      autor: data.autor || '',
      isbn: data.isbn || '',
      sinopse: data.sinopse || '',
      serie: data.serie || '',
      numeroSerie: data.numeroSerie || 0,
      editora: data.editora || '',
      ano: data.ano || 0,
      paginas: data.paginas || 0,
      formato: data.formato || '',
      capaBlob: data.capaBlob || null,
      capitulos: capitulos,
      avisos: avisos
    };
  }

  /* ================================================================== *
   * PDF — PDF.js oficial da Mozilla 4.10.38 (Apache-2.0), cópia
   * local versionada em js/vendor/ (CDN fora do ar derrubava a
   * importação de PDF). O PDF nunca sai do navegador.
   * ================================================================== */
  var PDFJS_URL = new URL('js/vendor/pdf.min.mjs?v=1', document.baseURI).href;
  var PDFJS_WORKER = new URL('js/vendor/pdf.worker.min.mjs?v=1', document.baseURI).href;
  var PAGES_PER_CHAPTER = 15;        // igual ao app Android
  var MIN_USEFUL_CHARS_PER_PAGE = 40;
  var ISBN_SEARCH_PAGES = 10;
  var pdfjsPromise = null;

  function loadPdfJs() {
    if (!pdfjsPromise) {
      pdfjsPromise = import(PDFJS_URL).then(function (pdfjs) {
        pdfjs.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
        return pdfjs;
      }).catch(function () {
        pdfjsPromise = null;
        throw new Error('Não consegui carregar o leitor de PDF. ' +
          'Recarregue a página e tente de novo; EPUB funciona sem internet.');
      });
    }
    return pdfjsPromise;
  }

  // Agrupa os itens de texto da página em linhas pela coordenada Y.
  function pageLines(items) {
    var lines = [];
    var current = null;
    items.forEach(function (item) {
      if (!item || typeof item.str !== 'string') return;
      var y = item.transform ? Math.round(item.transform[5]) : 0;
      if (!current || Math.abs(current.y - y) > 2) {
        current = { y: y, text: item.str };
        lines.push(current);
      } else {
        var needsSpace = current.text && !/\s$/.test(current.text) && !/^\s/.test(item.str);
        current.text += (needsSpace ? ' ' : '') + item.str;
      }
      if (item.hasEOL) current = null;
    });
    return lines.map(function (l) { return l.text.replace(/\s+/g, ' ').trim(); })
      .filter(Boolean);
  }

  function isPageNumberLine(line) {
    return /^\d{1,4}$/.test(line) ||
      /^(p[áa]gina|page)\s+\d{1,4}(\s+(de|of)\s+\d{1,4})?$/i.test(line) ||
      /^[-–—]\s*\d{1,4}\s*[-–—]$/.test(line);
  }

  // Remove cabeçalho/rodapé repetido e número de página.
  function cleanPages(pagesLines) {
    var counts = {};
    pagesLines.forEach(function (lines) {
      var edges = [];
      if (lines.length) edges.push(lines[0]);
      if (lines.length > 1) edges.push(lines[lines.length - 1]);
      edges.forEach(function (line) {
        var key = foldKey(line.replace(/\d+/g, '#'));
        if (key) counts[key] = (counts[key] || 0) + 1;
      });
    });
    var threshold = Math.max(3, Math.floor(pagesLines.length * 0.4));
    return pagesLines.map(function (lines) {
      return lines.filter(function (line, idx) {
        if (isPageNumberLine(line)) return false;
        var isEdge = idx === 0 || idx === lines.length - 1;
        if (isEdge && pagesLines.length >= 5) {
          var key = foldKey(line.replace(/\d+/g, '#'));
          if (key && counts[key] >= threshold) return false;
        }
        return true;
      }).join('\n');
    });
  }

  function parsePdf(file) {
    return loadPdfJs().then(function (pdfjs) {
      return file.arrayBuffer().then(function (buffer) {
        var task = pdfjs.getDocument({ data: new Uint8Array(buffer) });
        task.onPassword = function () {
          // Sem pedir senha nesta versão: erro simples e honesto.
          try { task.destroy(); } catch (e) {}
        };
        return task.promise.catch(function (err) {
          if (err && (err.name === 'PasswordException' || /password/i.test(err.message || ''))) {
            throw new Error('Este PDF é protegido por senha e não pode ser aberto aqui.');
          }
          throw new Error('Não consegui abrir este PDF. Ele pode estar danificado.');
        });
      }).then(function (pdf) {
        return extractPdf(pdf);
      });
    });
  }

  function extractPdf(pdf) {
    var numPages = pdf.numPages;
    var metaPromise = pdf.getMetadata().catch(function () { return null; });
    var outlinePromise = pdf.getOutline().catch(function () { return null; });

    var pagesLines = [];
    var chain = Promise.resolve();
    for (var p = 1; p <= numPages; p++) {
      (function (pageNum) {
        chain = chain.then(function () {
          return pdf.getPage(pageNum).then(function (page) {
            return page.getTextContent().then(function (content) {
              pagesLines[pageNum - 1] = pageLines(content.items);
              page.cleanup();
            });
          }).catch(function () { pagesLines[pageNum - 1] = []; });
        });
      })(p);
    }

    return chain.then(function () {
      var totalChars = pagesLines.reduce(function (sum, lines) {
        return sum + lines.join(' ').length;
      }, 0);
      if (!numPages || totalChars / numPages < MIN_USEFUL_CHARS_PER_PAGE) {
        throw new Error('Este PDF parece escaneado (imagem, sem texto). ' +
          'A leitura de PDF escaneado é um recurso futuro; por enquanto, use um PDF com texto selecionável ou um EPUB.');
      }
      var pages = cleanPages(pagesLines);
      var isbn = '';
      for (var i = 0; i < Math.min(ISBN_SEARCH_PAGES, pages.length) && !isbn; i++) {
        isbn = findIsbn(pages[i]);
      }
      return Promise.all([metaPromise, outlinePromise, renderPdfCover(pdf)])
        .then(function (parts) {
          var meta = parts[0] && parts[0].info ? parts[0].info : {};
          var outline = parts[1];
          return outlineChapters(pdf, outline, pages).then(function (chapters) {
            var titulo = (meta.Title || '').trim();
            var autor = (meta.Author || '').trim();
            // Título de PDF costuma vir lixo (nome de arquivo): desconfia.
            if (/\.pdf$/i.test(titulo) || titulo.length < 2) titulo = '';
            return finishBook({
              titulo: titulo,
              autor: autor,
              isbn: isbn,
              sinopse: '',
              serie: '', numeroSerie: 0,
              editora: '',
              ano: 0,
              paginas: numPages,
              formato: 'PDF',
              capaBlob: parts[2],
              chapters: chapters,
              avisos: titulo ? [] : ['O PDF não traz título nos metadados; confira antes de salvar.']
            });
          });
        });
    }).then(function (book) {
      try { pdf.destroy(); } catch (e) {}
      return book;
    }, function (err) {
      try { pdf.destroy(); } catch (e) {}
      throw err;
    });
  }

  // Capítulos pelo sumário (outline); sem sumário, blocos de 15 páginas.
  function outlineChapters(pdf, outline, pages) {
    var fallback = function () {
      var chapters = [];
      for (var start = 0; start < pages.length; start += PAGES_PER_CHAPTER) {
        chapters.push({
          titulo: 'Parte ' + (chapters.length + 1),
          texto: pages.slice(start, start + PAGES_PER_CHAPTER).join('\n\n')
        });
      }
      return chapters;
    };
    if (!outline || !outline.length) return Promise.resolve(fallback());

    var marks = [];
    var chain = Promise.resolve();
    outline.forEach(function (item) {
      chain = chain.then(function () {
        var dest = item.dest;
        var resolveDest = typeof dest === 'string'
          ? pdf.getDestination(dest).catch(function () { return null; })
          : Promise.resolve(dest);
        return resolveDest.then(function (resolved) {
          if (!resolved || !resolved[0]) return null;
          return pdf.getPageIndex(resolved[0]).catch(function () { return null; });
        }).then(function (pageIndex) {
          if (typeof pageIndex === 'number' && pageIndex >= 0 && pageIndex < pages.length) {
            marks.push({ titulo: (item.title || '').trim(), pagina: pageIndex });
          }
        });
      });
    });
    return chain.then(function () {
      marks.sort(function (a, b) { return a.pagina - b.pagina; });
      // Deduplica páginas repetidas e exige pelo menos 2 marcas úteis.
      var unique = marks.filter(function (m, i) {
        return i === 0 || m.pagina !== marks[i - 1].pagina;
      });
      if (unique.length < 2) return fallback();
      var chapters = [];
      if (unique[0].pagina > 0) {
        chapters.push({
          titulo: 'Início',
          texto: pages.slice(0, unique[0].pagina).join('\n\n')
        });
      }
      unique.forEach(function (mark, i) {
        var end = i + 1 < unique.length ? unique[i + 1].pagina : pages.length;
        chapters.push({
          titulo: mark.titulo,
          texto: pages.slice(mark.pagina, end).join('\n\n')
        });
      });
      return chapters;
    }).catch(fallback);
  }

  function renderPdfCover(pdf) {
    return pdf.getPage(1).then(function (page) {
      var viewport = page.getViewport({ scale: 1 });
      var scale = Math.min(2, 600 / Math.max(1, viewport.width));
      var scaled = page.getViewport({ scale: scale });
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(scaled.width);
      canvas.height = Math.round(scaled.height);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return page.render({ canvasContext: ctx, viewport: scaled }).promise.then(function () {
        page.cleanup();
        return new Promise(function (resolve) {
          canvas.toBlob(function (blob) { resolve(blob || null); }, 'image/jpeg', 0.85);
        });
      });
    }).catch(function () { return null; });
  }

  /* ================================================================== *
   * TXT / MD / HTML — texto puro, markdown simples e HTML sanitizado
   * (só o texto entra; script/marcação nunca executam). Capítulos por
   * títulos (#, h1/h2, "Capítulo N") ou blocos; mesmos limites de
   * tamanho/frases do resto e metadados confirmados sempre por você.
   * ================================================================== */
  var MAX_TEXT_BYTES = 50 * 1024 * 1024;
  var BLOCK_CHARS = 15000; // bloco quando não há títulos de capítulo

  function decodeTextFile(buffer) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch (e) {
      // Arquivo antigo em Windows-1252 (acentos) — comum em TXT pt-BR.
      return new TextDecoder('windows-1252').decode(buffer);
    }
  }

  function stripMarkdown(text) {
    return String(text || '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')            // imagens fora
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')          // link vira o texto
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '')
      .replace(/^\s*\d+[.)]\s+/gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/\*([^*]+)\*/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, '');
  }

  // Divide texto em capítulos por linhas-título; sem títulos, blocos.
  function chaptersFromHeadings(lines, isHeading) {
    var chapters = [];
    var current = null;
    lines.forEach(function (line) {
      var heading = isHeading(line);
      if (heading !== null) {
        current = { titulo: heading, texto: '' };
        chapters.push(current);
      } else {
        if (!current) { current = { titulo: '', texto: '' }; chapters.push(current); }
        current.texto += line + '\n';
      }
    });
    chapters = chapters.filter(function (c) { return c.texto.trim() || c.titulo; });
    var withText = chapters.filter(function (c) { return c.texto.trim().length > 0; });
    // Um capitulo unico com titulo tambem e capitulo de verdade:
    // sem isso ele virava "Parte 1" e o titulo era narrado como frase.
    if (withText.length >= 2 || (withText.length === 1 && withText[0].titulo))
      return chapters;
    // Sem capítulos de verdade: blocos de tamanho parecido.
    var full = lines.join('\n').trim();
    if (!full) return chapters;
    var blocks = [];
    var paragraphs = full.split(/\n\s*\n/);
    var buf = '';
    paragraphs.forEach(function (para) {
      if (buf && buf.length + para.length > BLOCK_CHARS) {
        blocks.push({ titulo: 'Parte ' + (blocks.length + 1), texto: buf });
        buf = '';
      }
      buf += (buf ? '\n\n' : '') + para;
    });
    if (buf.trim()) blocks.push({ titulo: 'Parte ' + (blocks.length + 1), texto: buf });
    return blocks.length ? blocks : chapters;
  }

  function parseTextLike(file, formato) {
    if (file.size > MAX_TEXT_BYTES) {
      return Promise.reject(new Error('Arquivo de texto maior que 50 MB; grande demais para abrir no navegador.'));
    }
    return file.arrayBuffer().then(function (buffer) {
      var raw = decodeTextFile(buffer);
      var titulo = '';
      var autor = '';
      var chapters;

      if (formato === 'HTML') {
        var titleMatch = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        if (titleMatch) titulo = htmlToText(titleMatch[1]).split('\n')[0].trim();
        var authorMatch = raw.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i) ||
          raw.match(/<meta[^>]+content=["']([^"']+)["'][^>]+name=["']author["']/i);
        if (authorMatch) autor = htmlToText(authorMatch[1]).trim();
        // Capítulos por h1/h2: corta o HTML nos títulos e extrai só texto
        // de cada pedaço com DOMParser inerte (htmlToText).
        var parts = raw.split(/(?=<h[12][\s>])/i);
        var headingParts = parts.filter(function (part) { return /^<h[12][\s>]/i.test(part.trim()); });
        if (headingParts.length >= 2) {
          chapters = parts.map(function (part) {
            var h = part.match(/^\s*<h[12][^>]*>([\s\S]*?)<\/h[12]>/i);
            var tiposHtml = [];
            var tipoReHtml = /epub:type\s*=\s*["']([^"']+)["']/gi;
            var mHtml;
            while ((mHtml = tipoReHtml.exec(part.slice(0, 4000))) !== null &&
                   tiposHtml.length < 8) tiposHtml.push(mHtml[1]);
            var rolesHtml = [];
            var roleReHtml = /\brole\s*=\s*["'](doc-[a-z-]+)["']/gi;
            while ((mHtml = roleReHtml.exec(part.slice(0, 4000))) !== null &&
                   rolesHtml.length < 8) rolesHtml.push(mHtml[1]);
            return {
              titulo: h ? htmlToText(h[1]).split('\n')[0].trim() : '',
              texto: htmlToText(part),
              epubTipos: tiposHtml,
              roles: rolesHtml
            };
          }).filter(function (c) { return c.texto.trim(); });
        } else {
          var textoHtml = htmlToText(raw);
          chapters = chaptersFromHeadings(textoHtml.split('\n'), function () { return null; });
        }
        if (!titulo) {
          var h1 = raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
          if (h1) titulo = htmlToText(h1[1]).split('\n')[0].trim();
        }
      } else {
        var text = raw.replace(/\r\n?/g, '\n');
        // Cerca de código markdown: mantém o conteúdo, tira as cercas.
        if (formato === 'MD') text = text.replace(/^```[^\n]*$/gm, '');
        var lines = text.split('\n');
        // Autor declarado nas primeiras linhas ("Autor: ...").
        for (var i = 0; i < Math.min(10, lines.length); i++) {
          var am = lines[i].match(/^\s*(?:autor|author)\s*:\s*(.+)$/i);
          if (am && !autor) autor = am[1].trim();
        }
        if (formato === 'MD') {
          var firstH1 = text.match(/^#\s+(.+)$/m);
          if (firstH1) titulo = stripMarkdown(firstH1[1]).trim();
          chapters = chaptersFromHeadings(lines, function (line) {
            var m = line.match(/^#{1,2}\s+(.+)$/);
            return m ? stripMarkdown(m[1]).trim() : null;
          }).map(function (c) {
            return { titulo: c.titulo, texto: stripMarkdown(c.texto) };
          });
        } else {
          chapters = chaptersFromHeadings(lines, function (line) {
            var t = line.trim();
            if (/^(cap[ií]tulo|chapter|parte|livro)\s+([0-9]+|[ivxlcdm]+)\b[^\n]{0,80}$/i.test(t)) return t;
            return null;
          });
        }
      }

      var isbn = findIsbn(raw.slice(0, 8000));
      return finishBook({
        titulo: titulo, autor: autor, isbn: isbn, sinopse: '',
        serie: '', numeroSerie: 0, editora: '', ano: 0, paginas: 0,
        formato: formato, capaBlob: null, chapters: chapters,
        avisos: ['Arquivo de texto sem capa; dá para buscar nos metadados.']
      });
    });
  }

  /* ================================================================== *
   * Importer
   * ================================================================== */
  var MAX_FILE_BYTES = 200 * 1024 * 1024;

  /* Metadados (01/01/2027): título nunca é nome técnico.
     Embutido primeiro (OPF/PDF); se o embutido for técnico
     (scan-…, import-…, hash, uuid, "untitled"), descarta e usa o
     nome do arquivo limpo; se o arquivo também for técnico, fica
     "Sem título" para a pessoa nomear — nunca scan-/import-. */
  function tituloTecnico(t) {
    var v = String(t || '').trim();
    if (!v || v.length < 2) return true;
    if (/^(sem t[ií]tulo|untitled|unknown|desconhecido|document|documento|livro|book|ebook|arquivo|file)$/i.test(v)) return true;
    if (/\.(epub|pdf|txt|md|markdown|html?)$/i.test(v)) return true;
    if (/^(scan|import|download|img|image|doc|file|arquivo|livro|book|ebook|temp|tmp|copy|copia|c[oó]pia)[-_ ]?\d/i.test(v)) return true;
    if (/^(scan|import)[-_]/i.test(v)) return true;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) return true;
    if (/^[0-9a-f]{16,}$/i.test(v.replace(/[-_ ]/g, ''))) return true;
    if (/^\d{6,}$/.test(v.replace(/[-_ ]/g, ''))) return true;
    if (!/[A-Za-zÀ-ÿ]{2,}/.test(v)) return true;
    return false;
  }
  function tituloDoArquivo(nome) {
    var v = String(nome || '')
      .replace(/\.(epub|pdf|txt|md|markdown|html?)$/i, '')
      .replace(/\[[^\]]*\]|\([^)]*(?:epub|pdf|scan|import|download)[^)]*\)/gi, ' ')
      .replace(/^(scan|import|download)[-_ ]+\d+[-_ ]*/i, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[-–—\s]+|[-–—\s]+$/g, '');
    if (tituloTecnico(v)) return '';
    /* "Autor - Título" comum em arquivo: separa só com autor
       curto e título de verdade depois do hífen. */
    var m = v.match(/^([A-Za-zÀ-ÿ.' ]{3,40}?)\s+-\s+(.{3,})$/);
    if (m && m[1].trim().split(' ').length <= 4 && !tituloTecnico(m[2])) {
      return { titulo: m[2].trim(), autor: m[1].trim() };
    }
    return { titulo: v, autor: '' };
  }
  function autorLimpo(a) {
    var v = String(a || '').replace(/\s+/g, ' ').trim();
    if (/^(unknown|desconhecido|autor desconhecido|anonymous|an[oô]nimo|sem autor)$/i.test(v)) return '';
    if (tituloTecnico(v)) return '';
    return v;
  }

  var Importer = {
    // ParsedBook {titulo,autor,isbn,sinopse,serie,numeroSerie,editora,ano,
    //             paginas,formato,capaBlob,capitulos:[{titulo,frases}],avisos[]}
    tituloTecnico: tituloTecnico,
    tituloDoArquivo: tituloDoArquivo,
    autorLimpo: autorLimpo,
    parseFile: function (file) {
      if (!file) return Promise.reject(new Error('Nenhum arquivo escolhido.'));
      if (file.size > MAX_FILE_BYTES) {
        return Promise.reject(new Error('Arquivo maior que 200 MB; grande demais para abrir no navegador.'));
      }
      var name = (file.name || '').toLowerCase();
      var type = file.type || '';
      var isEpub = /\.epub$/.test(name) || type === 'application/epub+zip';
      var isPdf = /\.pdf$/.test(name) || type === 'application/pdf';
      var isTxt = /\.txt$/.test(name) || type === 'text/plain';
      var isMd = /\.(md|markdown)$/.test(name) || type === 'text/markdown';
      var isHtml = /\.html?$/.test(name) || type === 'text/html';
      var job;
      if (isEpub) job = parseEpub(file);
      else if (isPdf) job = parsePdf(file);
      else if (isMd) job = parseTextLike(file, 'MD');
      else if (isHtml) job = parseTextLike(file, 'HTML');
      else if (isTxt) job = parseTextLike(file, 'TXT');
      else {
        return Promise.reject(new Error('Formato não suportado. Envie um EPUB, PDF, TXT, MD ou HTML.'));
      }
      return job.then(function (book) {
        book.autor = autorLimpo(book.autor);
        if (tituloTecnico(book.titulo)) {
          var doArquivo = tituloDoArquivo(file.name || '');
          book.titulo = doArquivo.titulo || 'Sem título';
          if (!book.autor && doArquivo.autor) book.autor = doArquivo.autor;
          if (book.titulo === 'Sem título') {
            book.avisos = (book.avisos || []).concat(
              ['Não achei um título de verdade no arquivo; nomeie antes de salvar.']);
          }
        } else {
          book.titulo = String(book.titulo).replace(/\s+/g, ' ').trim();
        }
        return book;
      });
    }
  };

  /* ================================================================== *
   * Metadata — BrasilAPI + Open Library.
   * Limites (iguais ao app): fila serial, 1,1s entre chamadas, timeout
   * 10s, até 2 novas tentativas com espera crescente em 429/403/5xx,
   * cache positivo permanente e negativo por 30 dias. Só ISBN ou
   * título+autor saem do navegador. Nunca aplica sozinho: devolve
   * candidatos ordenados e quem chama pergunta sempre a você.
   * ================================================================== */
  var MIN_SPACING_MS = 1100;
  var TIMEOUT_MS = 10000;
  var MAX_RETRIES = 2;
  var NEGATIVE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  var MAX_JSON_BYTES = 2 * 1024 * 1024;
  var MAX_COVER_BYTES_META = 5 * 1024 * 1024;

  var queue = Promise.resolve();
  var lastCallAt = 0;

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  /* Erro transitório (rede, 429, 403, 5xx, timeout, CSP, JSON quebrado):
     NUNCA vira cache negativo. "Não achei" confirmado é só 404/400 ou
     lista vazia numa resposta válida — esse sim cacheia por 30 dias. */
  function transientError(message) {
    var err = new Error(message || 'Fonte de metadados indisponível agora.');
    err.transient = true;
    return err;
  }

  // Fila serial + espaçamento: TODA chamada externa (metadados e capa)
  // passa por aqui, uma por vez, com 1,1s entre o início de cada uma.
  function enqueue(task) {
    var job = queue.then(function () {
      var wait = Math.max(0, lastCallAt + MIN_SPACING_MS - Date.now());
      return sleep(wait).then(function () {
        lastCallAt = Date.now();
        return task();
      });
    }, function () {
      var wait = Math.max(0, lastCallAt + MIN_SPACING_MS - Date.now());
      return sleep(wait).then(function () {
        lastCallAt = Date.now();
        return task();
      });
    });
    queue = job.then(function () {}, function () {});
    return job;
  }

  // GET JSON com timeout cobrindo cabeçalho E corpo da resposta.
  // Resolve {notFound:true} em 404/400 confirmado; {data} em sucesso;
  // lança erro transitório no resto (com até 2 novas tentativas).
  function fetchJsonOnce(url) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, TIMEOUT_MS) : null;
    var clear = function () { if (timer) clearTimeout(timer); };
    return fetch(url, {
      headers: { 'Accept': 'application/json' },
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      if (res.status === 404 || res.status === 400) {
        clear();
        return { notFound: true };
      }
      if (res.status === 429 || res.status === 403 || res.status >= 500) {
        clear();
        var err = transientError('Fonte de metadados ocupada (HTTP ' + res.status + ').');
        err.retryAfterMs = Math.min(15000,
          Math.max((Number(res.headers.get('Retry-After')) || 0) * 1000, 0));
        throw err;
      }
      if (!res.ok) {
        clear();
        throw transientError('Fonte de metadados respondeu HTTP ' + res.status + '.');
      }
      var length = Number(res.headers.get('Content-Length')) || 0;
      if (length > MAX_JSON_BYTES) {
        clear();
        throw transientError('Resposta de metadados grande demais.');
      }
      // O timer continua valendo enquanto o corpo chega.
      return res.text().then(function (text) {
        clear();
        if (text.length > MAX_JSON_BYTES) {
          throw transientError('Resposta de metadados grande demais.');
        }
        try { return { data: JSON.parse(text) }; }
        catch (e) { throw transientError('Resposta de metadados ilegível.'); }
      }, function (err) {
        clear();
        throw transientError('A fonte de metadados demorou ou caiu no meio da resposta.');
      });
    }, function () {
      clear();
      throw transientError('Sem conexão com a fonte de metadados.');
    });
  }

  function fetchJson(url) {
    var attempt = function (retry) {
      return enqueue(function () { return fetchJsonOnce(url); }).catch(function (err) {
        if (retry < MAX_RETRIES) {
          var backoff = Math.max(err.retryAfterMs || 0, 1000 * Math.pow(2, retry));
          return sleep(Math.min(15000, backoff)).then(function () { return attempt(retry + 1); });
        }
        throw err;
      });
    };
    return attempt(0);
  }

  /* Cache: loader resolve {payload} (positivo, permanente) ou
     {notFound:true} (negativo confirmado, 30 dias). Se o loader lança
     (transitório), nada é cacheado — a próxima vez tenta de novo. */
  function cached(key, loader) {
    var db = A.DB;
    if (!db) return loader();
    return db.cacheGet(key).then(function (hit) {
      if (hit) {
        if (!hit.negative) return { payload: hit.payload };
        if (Date.now() - hit.createdAt < NEGATIVE_TTL_MS) return { notFound: true };
      }
      return loader().then(function (outcome) {
        if (outcome && outcome.payload) {
          return db.cachePut(key, outcome.payload, false).then(function () { return outcome; });
        }
        if (outcome && outcome.notFound) {
          return db.cachePut(key, null, true).then(function () { return outcome; });
        }
        return outcome;
      });
    });
  }

  function tokenOverlap(a, b) {
    var ta = foldKey(a).split(' ').filter(function (w) { return w.length > 2; });
    var tb = {};
    foldKey(b).split(' ').forEach(function (w) { tb[w] = true; });
    if (!ta.length) return 0;
    var hits = ta.filter(function (w) { return tb[w]; }).length;
    return hits / ta.length;
  }

  function scoreCandidate(cand, titulo, autor, isbn) {
    var score = 0;
    if (isbn && cand.isbn && normalizeIsbn(cand.isbn) === isbn) score += 100;
    score += Math.round(tokenOverlap(titulo, cand.titulo) * 40);
    if (autor) score += Math.round(tokenOverlap(autor, cand.autor) * 25);
    if (cand.capaUrl) score += 5;
    if (cand.idioma === 'por' || cand.idioma === 'pt') score += 5;
    return score;
  }

  // Hosts de capa conhecidos/esperados, alinhados à CSP
  // (connect-src do netlify.toml): books.google SÓ .com/.com.br
  // (nada de books.google.<qualquer-coisa>), Amazon/archive.org por
  // subdomínio como nos curingas da CSP. Fora da lista, a capa
  // remota NÃO é baixada nem exibida (sem hotlink): fica a capa do
  // arquivo ou o placeholder.
  var COVER_HOSTS = ['covers.openlibrary.org', 'books.google.com', 'books.google.com.br',
    'images-na.ssl-images-amazon.com', 'm.media-amazon.com', 'archive.org'];
  function coverHostAllowed(url) {
    try {
      var parsed = new URL(url);
      if (parsed.protocol !== 'https:') return false;
      var host = parsed.hostname.toLowerCase();
      if (COVER_HOSTS.indexOf(host) !== -1) return true;
      return /\.(ssl-images-amazon|media-amazon)\.com$/.test(host) ||
        /\.archive\.org$/.test(host);
    } catch (e) { return false; }
  }

  // Tipo real da imagem pelos magic bytes (Content-Type pode mentir).
  // SVG fica fora de propósito.
  function imageTypeFromBytes(bytes) {
    if (!bytes || bytes.length < 12) return '';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
    if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
        bytes[8] === 0x61 && bytes[9] === 0x76 && bytes[10] === 0x69) return 'image/avif';
    if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
    return '';
  }

  function brasilApiCandidate(isbn) {
    return cached('brasilapi:isbn:' + isbn, function () {
      return fetchJson('https://brasilapi.com.br/api/isbn/v1/' + encodeURIComponent(isbn))
        .then(function (result) {
          if (result.notFound) return { notFound: true };
          var data = result.data;
          if (!data || typeof data !== 'object') {
            throw transientError('Resposta estranha da BrasilAPI.');
          }
          if (!data.title) return { notFound: true }; // resposta válida, sem o livro
          return { payload: {
            titulo: String(data.title || '').trim(),
            autor: Array.isArray(data.authors) ? data.authors.join(', ') : String(data.authors || ''),
            isbn: normalizeIsbn(data.isbn || isbn) || isbn,
            sinopse: String(data.synopsis || '').trim(),
            editora: String(data.publisher || '').trim(),
            ano: Number(data.year) || 0,
            paginas: Number(data.page_count) || 0,
            capaUrl: typeof data.cover_url === 'string' && coverHostAllowed(data.cover_url)
              ? data.cover_url : '',
            idioma: 'por',
            fonte: 'BrasilAPI'
          } };
        });
    }).then(function (outcome) {
      return outcome && outcome.payload ? outcome.payload : null;
    });
  }

  function openLibraryCandidates(titulo, autor, isbn) {
    var fields = 'title,author_name,isbn,cover_i,first_publish_year,publisher,' +
      'number_of_pages_median,language';
    var query, key;
    if (isbn) {
      query = 'q=' + encodeURIComponent('isbn:' + isbn);
      key = 'openlibrary:isbn:' + isbn;
    } else {
      query = 'title=' + encodeURIComponent(titulo) +
        (autor ? '&author=' + encodeURIComponent(autor) : '');
      key = 'openlibrary:busca:' + foldKey(titulo) + '|' + foldKey(autor);
    }
    return cached(key, function () {
      return fetchJson('https://openlibrary.org/search.json?' + query +
        '&fields=' + fields + '&limit=5')
        .then(function (result) {
          if (result.notFound) return { notFound: true };
          var data = result.data;
          if (!data || !Array.isArray(data.docs)) {
            throw transientError('Resposta estranha da Open Library.');
          }
          var list = data.docs.map(function (doc) {
            var docIsbn = '';
            (doc.isbn || []).forEach(function (value) {
              if (!docIsbn) docIsbn = normalizeIsbn(value);
            });
            return {
              titulo: String(doc.title || '').trim(),
              autor: Array.isArray(doc.author_name) ? doc.author_name.join(', ') : '',
              isbn: docIsbn,
              sinopse: '',
              editora: Array.isArray(doc.publisher) && doc.publisher.length
                ? String(doc.publisher[0]) : '',
              ano: Number(doc.first_publish_year) || 0,
              paginas: Number(doc.number_of_pages_median) || 0,
              capaUrl: doc.cover_i
                ? 'https://covers.openlibrary.org/b/id/' + doc.cover_i + '-L.jpg?default=false'
                : '',
              idioma: Array.isArray(doc.language) && doc.language.length
                ? String(doc.language[0]) : '',
              fonte: 'Open Library'
            };
          }).filter(function (c) { return c.titulo; });
          // Lista vazia confirmada = não achei (cache negativo vale).
          return list.length ? { payload: list } : { notFound: true };
        });
    }).then(function (outcome) {
      return outcome && outcome.payload ? outcome.payload : [];
    });
  }

  var Metadata = {
    // Candidatos ordenados por score. Nunca lança: fonte fora (erro
    // transitório) = lista menor agora, sem envenenar o cache.
    candidates: function (titulo, autor, isbn) {
      var cleanIsbn = normalizeIsbn(isbn || '');
      var cleanTitle = tituloTecnico(titulo) ? '' : String(titulo || '').trim();
      var cleanAuthor = autorLimpo(autor);
      if (!cleanIsbn && !cleanTitle) return Promise.resolve([]);

      var jobs = [];
      if (cleanIsbn) jobs.push(brasilApiCandidate(cleanIsbn).catch(function () { return null; }));
      jobs.push(openLibraryCandidates(cleanTitle, cleanAuthor, cleanIsbn)
        .catch(function () { return []; }));

      return Promise.all(jobs).then(function (parts) {
        var all = [];
        parts.forEach(function (part) {
          if (Array.isArray(part)) all = all.concat(part);
          else if (part) all.push(part);
        });
        var seen = {};
        var unique = all.filter(function (cand) {
          var key = cand.isbn || (foldKey(cand.titulo) + '|' + foldKey(cand.autor));
          if (seen[key]) {
            var prev = seen[key];
            var prevRich = (prev.capaUrl ? 1 : 0) + (prev.sinopse ? 1 : 0);
            var candRich = (cand.capaUrl ? 1 : 0) + (cand.sinopse ? 1 : 0);
            if (candRich > prevRich) {
              all[all.indexOf(prev)] = cand;
              seen[key] = cand;
            }
            return false;
          }
          seen[key] = cand;
          return true;
        });
        unique.forEach(function (cand) {
          cand.score = scoreCandidate(cand, cleanTitle, cleanAuthor, cleanIsbn);
          /* Online só entra como candidato FORTE: ISBN igual, ou
             título quase igual (e autor compatível quando há
             autor). Candidato fraco não aparece para não trocar
             capa/autor do arquivo por livro errado. */
          var isbnIgual = cleanIsbn && cand.isbn &&
            normalizeIsbn(cand.isbn) === cleanIsbn;
          var tituloForte = cleanTitle &&
            tokenOverlap(cleanTitle, cand.titulo) >= 0.8 &&
            tokenOverlap(cand.titulo, cleanTitle) >= 0.6;
          var autorOk = !cleanAuthor || !cand.autor ||
            tokenOverlap(cleanAuthor, cand.autor) >= 0.5;
          cand.forte = !!(isbnIgual || (tituloForte && autorOk));
        });
        unique = unique.filter(function (cand) { return cand.forte; });
        unique.sort(function (a, b) { return b.score - a.score; });
        return unique;
      }).catch(function () { return []; });
    },

    /* Baixa a capa com a mesma fila/espaçamento dos metadados,
       validando https, host conhecido, tipo, tamanho (até 5 MB) e
       magic bytes. Timeout cobre o corpo. Falhou = null, e quem chama
       usa a capa do arquivo/placeholder — nunca salva a URL remota. */
    downloadCover: function (url) {
      if (!url || !coverHostAllowed(url)) return Promise.resolve(null);
      var attempt = function (retry) {
        return enqueue(function () {
          var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
          var timer = controller ? setTimeout(function () { controller.abort(); }, TIMEOUT_MS) : null;
          var clear = function () { if (timer) clearTimeout(timer); };
          return fetch(url, {
            signal: controller ? controller.signal : undefined,
            referrerPolicy: 'no-referrer'
          }).then(function (res) {
            if (res.status === 429 || res.status === 403 || res.status >= 500) {
              clear();
              throw transientError('Capa ocupada (HTTP ' + res.status + ').');
            }
            if (!res.ok) { clear(); return null; }
            var type = (res.headers.get('Content-Type') || '').split(';')[0].trim();
            if (type && !/^image\//.test(type)) { clear(); return null; }
            var length = Number(res.headers.get('Content-Length')) || 0;
            if (length > MAX_COVER_BYTES_META) { clear(); return null; }
            return res.blob().then(function (blob) {
              clear();
              if (!blob.size || blob.size > MAX_COVER_BYTES_META) return null;
              return blob.slice(0, 16).arrayBuffer().then(function (buf) {
                var realType = imageTypeFromBytes(new Uint8Array(buf));
                if (!realType) return null;
                return blob.type === realType ? blob : new Blob([blob], { type: realType });
              });
            }, function () { clear(); throw transientError('Capa caiu no meio do download.'); });
          }, function () { clear(); throw transientError('Sem conexão para baixar a capa.'); });
        }).catch(function (err) {
          if (err && err.transient && retry < MAX_RETRIES) {
            return sleep(1000 * Math.pow(2, retry)).then(function () { return attempt(retry + 1); });
          }
          return null;
        });
      };
      return attempt(0);
    }
  };

  A.Text = Text;
  A.ZipReader = ZipReader; // pacote de áudio do Colab reusa o leitor ZIP seguro
  A.Importer = Importer;
  A.Metadata = Metadata;
})();
