/* Audiolivros — interface do site (biblioteca, busca, vozes, ajustes,
   importar, detalhe e player). Dados/importação/narração vêm de
   window.Audiolivros (data.js, importer.js, player.js). */
(function () {
  "use strict";
  var A = window.Audiolivros || {};
  var Secoes = A.Secoes || null;
  var DB = A.DB, Settings = A.Settings, Importer = A.Importer,
      Metadata = A.Metadata, Text = A.Text, Player = A.Player, Voices = A.Voices,
      Conta = A.Conta, Drive = A.Drive, PiperVoices = A.PiperVoices,
      KokoroVoices = A.KokoroVoices,
      CatalogoVozes = window.AudiolivrosCatalogoVozes || null;

  /* ---------------- utilidades ---------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function erroAmigavel(e, padrao) {
    var m = e && e.message ? String(e.message) : "";
    if (!m || /failed to fetch|networkerror|load failed/i.test(m)) return padrao;
    if (/^[\x00-\x7F]+$/.test(m) && !/[áéíóúâêôãõç]/i.test(m) &&
        /error|failed|exception|invalid|undefined|null|wasm|onnx|session|tensor/i.test(m)) return padrao;
    return m;
  }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function icone(nome, cls) {
    return '<span class="msr ' + (cls || "") + '" aria-hidden="true">' + nome + "</span>";
  }
  function fold(s) {
    if (Text && Text.foldKey) return Text.foldKey(s || "");
    return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  }
  function toast(msg) {
    var t = document.createElement("div");
    t.className = "toast"; t.textContent = msg;
    $("#toasts").appendChild(t);
    setTimeout(function () { t.remove(); }, 4200);
  }
  function fmtDuracao(min) {
    if (!isFinite(min) || min <= 0) return "";
    min = Math.max(1, Math.round(min));
    if (min < 60) return min + " min";
    var h = Math.floor(min / 60), m = min % 60;
    return h + "h" + (m ? " " + String(m).padStart(2, "0") + "min" : "");
  }
  function saudacao() {
    var h = new Date().getHours();
    return h < 6 ? "Boa madrugada" : h < 12 ? "Bom dia" : h < 18 ? "Boa tarde" : "Boa noite";
  }

  /* ---------------- estado ---------------- */
  var settings = {};
  var livros = [];
  var vista = "biblioteca";           // biblioteca|busca|vozes|ajustes|perfil|detalhe|importar
  var livroAtualId = null;
  var playerAberto = false;
  var capitulosPlayer = null;         // capítulos do livro tocando (acompanhar leitura)
  var capitulosDetalhe = null;
  var limitePrateleira = {};          // paginação leve por prateleira
  var busca = { texto: "", status: "todos", colecao: "todas", formato: "todos" };
  var importacao = null;              // {parsed, candidatos, escolhido}
  var catalogoPiper = null;  // estado das Piper (baixada/tamanho) p/ o catálogo
  var catalogoKokoro = null; // estado das Kokoro (download compartilhado)
  var vozesCache = null;
  var vozesAssinatura = "";   // detecta voz nova/tardia (voiceschanged)
  var vozesTimer = null;
  var livroAnexarOriginalId = null;
  var modoEscolherPonto = false;  // "escolher ponto" no acompanhar leitura
  var pontoEscolhido = null;      // {capitulo, frase} aguardando confirmação
  var secaoPuladaDispensadaEm = 0; // banner de seção pulada já fechado
  var filaSecoesPuladas = [];      // pulos aguardando o aviso agrupado
  var timerSecoesPuladas = null;

  function paginaTamanho() {
    var w = window.innerWidth;
    return w <= 760 ? 6 : w <= 1100 ? 10 : 14;   // celular menos, tablet/desktop mais
  }

  /* ---------------- ajustes ---------------- */
  function carregarSettings() {
    var padrao = (A.DEFAULT_SETTINGS) || {};
    var salvos = {};
    try { salvos = (Settings && Settings.load()) || {}; } catch (e) { salvos = {}; }
    settings = Object.assign({}, padrao, salvos);
    settings.conta = Object.assign({}, padrao.conta || {}, salvos.conta || {});
    // padrões seguros caso a outra frente use outros nomes de valor
    if (settings.tema == null) settings.tema = "sistema";
    if (settings.corDaCapa == null) settings.corDaCapa = true;
    if (settings.capaTelaCheia == null) settings.capaTelaCheia = true;
    if (settings.desfoque == null) settings.desfoque = 0.55;
    if (settings.passoVoltar == null) settings.passoVoltar = 15;
    if (settings.passoAvancar == null) settings.passoAvancar = 15;
    if (settings.velocidadePadrao == null) settings.velocidadePadrao = 1;
    if (settings.destaqueFrase == null) settings.destaqueFrase = true;
    if (settings.mostrarProgresso == null) settings.mostrarProgresso = true;
    if (settings.mostrarRestante == null) settings.mostrarRestante = true;
    if (settings.animacoes == null) settings.animacoes = true;
    if (settings.vozOnlinePermitida == null) settings.vozOnlinePermitida = false;
    if (!Array.isArray(settings.vozesFavoritas)) settings.vozesFavoritas = [];
    settings.vozesFavoritas = settings.vozesFavoritas.filter(function (id) {
      return typeof id === "string" && id;
    });
    settings.filtroVozes = CatalogoVozes
      ? CatalogoVozes.normalizarEstado(settings.filtroVozes)
      : { busca: "", filtros: [] };
  }
  function salvarSettings() {
    try { if (Settings) Settings.save(settings); } catch (e) { /* localStorage cheio/indisponível */ }
  }
  function temaEfetivo() {
    var t = String(settings.tema || "sistema").toLowerCase();
    if (t === "escuro" || t === "dark") return "escuro";
    if (t === "claro" || t === "light") return "claro";
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "escuro" : "claro";
  }
  function aplicarSettings() {
    var h = document.documentElement;
    h.dataset.tema = temaEfetivo();
    var tc = settings.tamanhoCards;
    h.dataset.cards = tc === 0 || tc === "pequeno" ? "pequeno"
      : tc === 2 || tc === "grande" ? "grande" : "medio";
    h.dataset.alvosGrandes = settings.alvosGrandes ? "1" : "0";
    h.dataset.altoContraste = settings.altoContraste ? "1" : "0";
    h.dataset.reduzirAnimacoes = settings.reduzirAnimacoes ? "1" : "0";
    h.dataset.animacoes = settings.animacoes === false ? "0" : "1";
    h.classList.toggle("sem-animacoes", settings.animacoes === false);
    h.dataset.modoCarro = settings.modoCarro ? "1" : "0";
    h.dataset.destaqueFrase = settings.destaqueFrase === false ? "0" : "1";
    h.dataset.sepia = settings.sepia ? "1" : "0";
    var fl = String(settings.fonteLeitura || "").toLowerCase();
    h.dataset.fonteLeitura = (fl.indexOf("sans") >= 0 || fl.indexOf("roboto") >= 0) ? "sans" : "serif";
    var escala = Number(settings.fonte);
    if (!isFinite(escala) || escala <= 0) escala = 1;
    h.style.setProperty("--escala-fonte", escala);
    var tamLeitura = Number(settings.fonteLeitura);
    h.style.setProperty("--escala-leitura",
      isFinite(tamLeitura) && tamLeitura > 4 ? tamLeitura / 17 : escala);
    var desfoque = Number(settings.desfoque);
    if (!isFinite(desfoque)) desfoque = 0.55;
    var px = (desfoque > 1 ? desfoque / 100 : desfoque) * 64; // 0–1 (aceita 0–100)
    h.style.setProperty("--desfoque", Math.round(px) + "px");
    if (!settings.corDaCapa) limparCorCapa();
    else if (Player && Player.state && Player.state.tocando)
      aplicarCorCapa(Player.state.capaUrl || capaUrl(livroTocando()));
  }
  function definirSetting(chave, valor) {
    settings[chave] = valor;
    if (chave === "vozOnlinePermitida" || chave === "processamentoRapidoOnline") vozesCache = null; // lista muda
    salvarSettings();
    aplicarSettings();
  }

  /* "Metadados só no Wi-Fi" honesto: usa navigator.connection quando o
     navegador informa o tipo (celular bloqueia). Quando não informa
     (comum no desktop), não dá para distinguir Wi-Fi de celular —
     effectiveType mede velocidade, não o tipo — então a busca pode
     acontecer e o texto do ajuste declara essa limitação. */
  function podeBuscarMetadados() {
    if (!navigator.onLine) return false;
    if (!settings.metadadosSoWifi) return true;
    var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (conn && conn.saveData) return false;
    var tipo = conn && conn.type ? String(conn.type).toLowerCase() : "";
    if (tipo === "cellular" || tipo === "bluetooth" || tipo === "wimax" || tipo === "none") return false;
    return true; // wifi/ethernet, ou navegador que não informa o tipo
  }

  /* -------- cor da capa no site todo (só enquanto toca) --------
     Contraste WCAG calculado de verdade: a cor primária derivada da
     capa precisa de >= 4,5:1 contra o fundo/superfície do tema E o
     texto sobre ela (preto ou branco, o melhor) também >= 4,5:1 —
     inclusive capa amarela/verde/ciano/clara/escura. A busca varre a
     luminosidade e escolhe a mais perto da preferida que passa. */
  /* contraste:inicio (funções puras, testáveis) */
  function hslParaRgb(h, s, l) {
    h = ((h % 360) + 360) % 360 / 360; s /= 100; l /= 100;
    if (s === 0) { var v = Math.round(l * 255); return [v, v, v]; }
    var q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    var p = 2 * l - q;
    function canal(t) {
      if (t < 0) t += 1;
      if (t > 1) t -= 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    }
    return [Math.round(canal(h + 1 / 3) * 255),
            Math.round(canal(h) * 255),
            Math.round(canal(h - 1 / 3) * 255)];
  }
  function luminancia(rgb) {
    function f(c) {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function razaoContraste(rgbA, rgbB) {
    var la = luminancia(rgbA), lb = luminancia(rgbB);
    var maior = Math.max(la, lb), menor = Math.min(la, lb);
    return (maior + 0.05) / (menor + 0.05);
  }
  /* Margem acima do mínimo WCAG (4,5:1): o arredondamento do hsl()
     no navegador nunca derruba o resultado para baixo do mínimo. */
  var CONTRASTE_MINIMO = 4.6;
  /* Escolhe luminosidade p/ (h,s) que passa em tudo: cor contra cada
     fundo dado e texto preto/branco sobre a cor, tudo >= 4,6:1.
     Devolve {l, textoPreto, rgb} ou null se impossível. */
  function ajustarCorContraste(h, s, fundos, lPreferida) {
    var melhor = null;
    for (var l = 2; l <= 98; l += 1) {
      var rgb = hslParaRgb(h, s, l);
      var ok = true;
      for (var i = 0; i < fundos.length; i++) {
        if (razaoContraste(rgb, fundos[i]) < CONTRASTE_MINIMO) { ok = false; break; }
      }
      if (!ok) continue;
      var comPreto = razaoContraste([0, 0, 0], rgb);
      var comBranco = razaoContraste([255, 255, 255], rgb);
      if (Math.max(comPreto, comBranco) < CONTRASTE_MINIMO) continue;
      var distancia = Math.abs(l - lPreferida);
      if (!melhor || distancia < melhor.distancia) {
        melhor = { l: l, rgb: rgb, textoPreto: comPreto >= comBranco, distancia: distancia };
      }
    }
    return melhor;
  }
  /* Container (fundo + texto) com contraste garantido em QUALQUER
     matiz/saturação, nos dois temas. O fundo NÃO é fixo: com fundo
     fixo em 30% no tema escuro, amarelo/verde claro (h≈60) tem
     luminância média e nenhum texto tingido chega a 4,5:1 sobre ele
     (o ajuste devolvia null e o texto caía no padrão do tema, com
     2,1–3,8:1). Aqui a luminosidade do fundo anda para longe do
     meio (escurece no escuro, clareia no claro) até o texto do
     container — e também o texto comum do tema, que aparece sobre o
     container em card selecionado/zona de soltar — passar de 4,6:1.
     Devolve {lFundo, satFundo, lTexto, satTexto} ou null. */
  function ajustarContainerContraste(hue, sat, escuro) {
    var satTexto = Math.min(70, sat + 10);
    var lFundoPref = escuro ? 30 : 90;
    var lTextoPref = escuro ? 92 : 16;
    // --on-surface e --on-surface-variant reais de cada tema (CSS).
    var textosDoTema = escuro
      ? [[236, 233, 251], [179, 173, 210]]
      : [[23, 20, 43], [85, 80, 110]];
    var candidatos = [];
    var lMin = escuro ? 8 : 78, lMax = escuro ? 42 : 97;
    for (var l = lMin; l <= lMax; l += 1) candidatos.push(l);
    candidatos.sort(function (a, b) {
      return Math.abs(a - lFundoPref) - Math.abs(b - lFundoPref);
    });
    for (var i = 0; i < candidatos.length; i++) {
      var lFundo = candidatos[i];
      var fundoRgb = hslParaRgb(hue, sat, lFundo);
      var ok = true;
      for (var j = 0; j < textosDoTema.length; j++) {
        if (razaoContraste(textosDoTema[j], fundoRgb) < CONTRASTE_MINIMO) { ok = false; break; }
      }
      if (!ok) continue;
      var texto = ajustarCorContraste(hue, satTexto, [fundoRgb], lTextoPref);
      if (texto) {
        return { lFundo: lFundo, satFundo: sat, lTexto: texto.l, satTexto: satTexto };
      }
    }
    return null;
  }
  /* contraste:fim */

  function rgbParaHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
    if (max === min) return [260, 30, l * 100];
    var d = max - min, s = l > 0.5 ? d / (2 - max - min) : d / (max + min), h;
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0));
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return [h * 60, s * 100, l * 100];
  }

  var corCapaChave = null;   // url+tema já processados (evita repetir)
  var corCapaGeracao = 0;    // invalida carregamento de livro anterior
  function removerVariaveisCor() {
    var raiz = document.documentElement.style;
    ["--primary", "--on-primary", "--primary-container", "--on-primary-container",
     "--secondary", "--on-secondary", "--secondary-container", "--on-secondary-container",
     "--tertiary", "--on-tertiary"]
      .forEach(function (v) { raiz.removeProperty(v); });
    var meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", temaEfetivo() === "escuro" ? "#17142e" : "#4f46e5");
  }
  function aplicarCorCapa(url) {
    if (!settings.corDaCapa || !url) { limparCorCapa(); return; }
    var chave = url + "|" + temaEfetivo();
    if (corCapaChave === chave) return;
    corCapaChave = chave;
    var geracao = ++corCapaGeracao;
    removerVariaveisCor(); // trocou de livro: nunca mantém a cor anterior
    var img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = function () {
      if (geracao !== corCapaGeracao) return;
      try {
        var c = document.createElement("canvas"); c.width = c.height = 24;
        var ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0, 24, 24);
        var dados = ctx.getImageData(0, 0, 24, 24).data;
        var melhor = null, melhorPeso = -1;
        for (var i = 0; i < dados.length; i += 4) {
          var hsl = rgbParaHsl(dados[i], dados[i + 1], dados[i + 2]);
          var peso = hsl[1] * (1 - Math.abs(hsl[2] - 48) / 60);
          if (peso > melhorPeso) { melhorPeso = peso; melhor = hsl; }
        }
        // Capa cinza/sem cor: limpa e volta ao índigo (chave fica, sem repetir).
        if (!melhor || melhor[1] < 12) { removerVariaveisCor(); return; }
        var h = Math.round(melhor[0]), s = Math.min(78, Math.max(42, melhor[1]));
        var escuro = temaEfetivo() === "escuro";
        // Fundos reais dos dois temas (bg + surface do CSS).
        var fundos = escuro
          ? [[13, 11, 30], [23, 20, 46], [31, 27, 61]]
          : [[245, 244, 251], [255, 255, 255], [239, 237, 248]];
        var lPref = escuro ? 76 : 42;
        var primaria = ajustarCorContraste(h, s, fundos, lPref);
        var secundaria = ajustarCorContraste((h + 32) % 360, s, fundos, escuro ? 78 : 44);
        var terciaria = ajustarCorContraste((h + 64) % 360, s, fundos, escuro ? 80 : 46);
        if (!primaria || !secundaria || !terciaria) { removerVariaveisCor(); return; }
        var raiz = document.documentElement.style;
        function aplicar(nome, ajuste, hue, sat, textoPreto) {
          if (!ajuste) return;
          raiz.setProperty(nome, "hsl(" + hue + " " + sat + "% " + ajuste.l + "%)");
          raiz.setProperty("--on-" + nome.slice(2),
            (textoPreto == null ? ajuste.textoPreto : textoPreto) ? "#000000" : "#ffffff");
        }
        // O texto sobre --primary também aparece sobre os gradientes
        // primary→secondary→tertiary (logo, capa placeholder, FAB):
        // preto ou branco é escolhido pelo pior caso dos três fundos.
        var fundosGradiente = [primaria.rgb, secundaria.rgb, terciaria.rgb];
        function piorRazao(textoRgb) {
          return Math.min.apply(null, fundosGradiente.map(function (f) {
            return razaoContraste(textoRgb, f);
          }));
        }
        var onPrimariaPreto = piorRazao([0, 0, 0]) >= piorRazao([255, 255, 255]);
        aplicar("--primary", primaria, h, s, onPrimariaPreto);
        aplicar("--secondary", secundaria, (h + 32) % 360, s);
        aplicar("--tertiary", terciaria, (h + 64) % 360, s);
        // Containers: fundo E texto calculados juntos (a luminosidade
        // do fundo se ajusta à matiz — ver ajustarContainerContraste).
        // Se algo não passar, mantém o container padrão do tema, que
        // já tem contraste, em vez de fundo novo com texto velho.
        function container(nome, hue, sat) {
          var ajuste = ajustarContainerContraste(hue, sat, escuro);
          if (!ajuste) return;
          raiz.setProperty(nome,
            "hsl(" + hue + " " + ajuste.satFundo + "% " + ajuste.lFundo + "%)");
          raiz.setProperty("--on-" + nome.slice(2),
            "hsl(" + hue + " " + ajuste.satTexto + "% " + ajuste.lTexto + "%)");
        }
        container("--primary-container", h, Math.round(s * 0.75));
        container("--secondary-container", (h + 32) % 360, Math.round(s * 0.7));
        var meta = $('meta[name="theme-color"]');
        if (meta) meta.setAttribute("content",
          "hsl(" + h + " " + s + "% " + (escuro ? 22 : primaria.l) + "%)");
      } catch (e) {
        // Capa sem CORS/ilegível: limpa e mantém o índigo, sem cor presa.
        if (geracao === corCapaGeracao) removerVariaveisCor();
      }
    };
    img.onerror = function () {
      if (geracao === corCapaGeracao) removerVariaveisCor();
    };
    img.src = url;
  }
  function limparCorCapa() {
    corCapaChave = null;
    corCapaGeracao++;
    removerVariaveisCor();
  }

  /* ---------------- livros: campos tolerantes ---------------- */
  var urlsCapa = {};
  /* URL de capa exibível só se for blob:/data: de imagem local.
     Registro antigo/backup com capaUrl remota (mesmo de host
     conhecido) NÃO é exibido como hotlink: fica o placeholder, até
     a capa existir como blob baixado e validado no aparelho. Isso
     também impede backup adulterado de injetar CSS/URL arbitrária. */
  function urlCapaSegura(url) {
    var u = String(url || "");
    if (/^blob:/.test(u)) return u;
    if (/^data:image\/(jpeg|png|gif|webp|avif|bmp);base64,/i.test(u)) return u;
    return null;
  }
  function capaUrl(livro) {
    if (!livro) return null;
    if (livro.capaUrl && urlCapaSegura(livro.capaUrl)) return livro.capaUrl;
    if (livro.capa && typeof livro.capa === "string" && urlCapaSegura(livro.capa)) return livro.capa;
    var blob = livro.capaBlob || (livro.capa instanceof Blob ? livro.capa : null);
    if (blob) {
      if (!urlsCapa[livro.id]) urlsCapa[livro.id] = URL.createObjectURL(blob);
      return urlsCapa[livro.id];
    }
    return null;
  }
  function statusLivro(l) {
    var s = fold(l && l.status);
    if (s === "ouvido" || s.indexOf("conclu") >= 0 || s.indexOf("termin") >= 0) return "concluido";
    if (s === "ouvindo" || s.indexOf("lendo") >= 0 || s.indexOf("andamento") >= 0) return "ouvindo";
    if (progressoLivro(l) > 0 && progressoLivro(l) < 1) return "ouvindo";
    return "quero-ouvir";
  }
  function statusParaSalvar(interno) {
    return interno === "concluido" ? "OUVIDO" : interno === "ouvindo" ? "OUVINDO" : "QUERO_OUVIR";
  }
  function progressoLivro(l) {
    if (!l) return 0;
    var st = fold(l.status);
    if (st === "ouvido" || st.indexOf("conclu") >= 0) return 1;
    if (typeof l.progresso === "number") return Math.min(1, Math.max(0, l.progresso > 1 ? l.progresso / 100 : l.progresso));
    if (l.progresso && typeof l.progresso.percentual === "number") return Math.min(1, l.progresso.percentual / 100);
    var cap = posicaoLivro(l).capitulo, total = l.totalCapitulos || (l.capitulos && l.capitulos.length) || 0;
    return total ? Math.min(1, cap / total) : 0;
  }
  function posicaoLivro(l) {
    var p = (l && typeof l.progresso === "object" && l.progresso) || {};
    return {
      capitulo: Number(l && (l.capituloAtual != null ? l.capituloAtual
        : l.progressoCapitulo != null ? l.progressoCapitulo : p.capitulo)) || 0,
      frase: Number(l && (l.fraseAtual != null ? l.fraseAtual
        : l.progressoFrase != null ? l.progressoFrase : p.frase)) || 0
    };
  }
  function restanteLivro(l) {
    var total = Number(l && (l.duracaoMinutos || (l.duracaoEstimadaMs ? l.duracaoEstimadaMs / 60000 : 0))) || 0;
    if (!total && l && l.totalFrases) total = l.totalFrases * 0.07; // ~4,2s por frase
    if (!total) return "";
    var resta = total * (1 - progressoLivro(l));
    return resta > 1 ? "faltam " + fmtDuracao(resta) : "";
  }
  /* ---------- seções fora da história ----------
     Créditos/sumário/dedicatória/prefácio/notas/apêndice aparecem
     com categoria + confiança, a escolha fica gravada por livro e
     seção pulada continua na lista, navegável ("ouvir mesmo
     assim"). Nada é apagado nem pulado em silêncio. */
  function infoSecaoCapitulo(livro, capitulos, i) {
    var ch = (capitulos || [])[i] || {};
    var secao = ch.secao || null;
    if (!secao && Secoes) {
      secao = Secoes.classificarCapitulo({
        titulo: ch.titulo, frases: ch.frases,
        indice: i, total: (capitulos || []).length
      });
      ch.secao = secao; // cache da sessão (livro antigo)
    }
    if (!secao) return null;
    var escolha = livro && livro.secoesEscolhas
      ? (livro.secoesEscolhas[String(i)] || null) : null;
    return {
      categoria: secao.categoria, rotulo: secao.rotulo,
      confianca: secao.confianca, acao: secao.acao,
      protegido: !!secao.protegido, motivos: secao.motivos || [],
      escolha: escolha,
      decisao: Secoes ? Secoes.decidir(secao, {
        escolha: escolha, modo: livro ? (livro.modoSecoes || null) : null
      }) : "ouvir"
    };
  }
  function secaoRelevante(info) {
    return !!info && (info.protegido && info.categoria !== "historia" ||
      info.confianca >= 60);
  }
  function textoEstadoSecao(info) {
    if (!info) return "";
    if (info.protegido) return "sempre reproduzido";
    if (info.decisao === "pular") return "será pulado na leitura";
    if (info.decisao === "perguntar") return "vou perguntar antes de narrar";
    if (info.escolha === "ouvir") return "você escolheu ouvir";
    return "será ouvido";
  }
  function seloSecaoHtml(info) {
    if (!secaoRelevante(info)) return "";
    var rotulo = info.protegido
      ? info.rotulo + " · sempre reproduzido"
      : info.rotulo + " · " + info.confianca + "% de confiança · " +
        textoEstadoSecao(info);
    return '<span class="selo-secao' +
      (info.decisao === "pular" ? " pulada" : "") + '">' +
      icone(info.decisao === "pular" ? "skip_next" : "info") +
      esc(rotulo) + "</span>";
  }
  async function definirEscolhaSecao(livro, i, escolha) {
    if (!livro) return;
    if (!livro.secoesEscolhas || typeof livro.secoesEscolhas !== "object")
      livro.secoesEscolhas = {};
    if (escolha) livro.secoesEscolhas[String(i)] = escolha;
    else delete livro.secoesEscolhas[String(i)];
    try { await DB.putBook(livro); } catch (e) { /* fica na memória */ }
  }
  async function definirModoSecoes(livro, modo, limparEscolhas) {
    if (!livro) return;
    livro.modoSecoes = modo;
    if (limparEscolhas) livro.secoesEscolhas = {};
    try { await DB.putBook(livro); } catch (e) { /* fica na memória */ }
  }
  function capaHtml(livro, selo) {
    var url = capaUrl(livro);
    var titulo = (livro && livro.titulo) || "Sem título";
    var iniciais = titulo.split(/\s+/).filter(Boolean).slice(0, 3)
      .map(function (p) { return p[0].toUpperCase(); }).join("");
    return '<span class="capa">' +
      (url ? '<img src="' + esc(url) + '" alt="" loading="lazy" data-capa-img data-iniciais="' +
             esc(iniciais) + '">'
           : '<span class="capa-placeholder">' + icone("auto_stories") +
             '<span class="iniciais">' + esc(iniciais) + "</span></span>") +
      (selo ? '<span class="selo">' + esc(selo) + "</span>" : "") +
      '<span class="play-flutuante">' + icone("play_arrow", "fill") + "</span></span>";
  }
  function cardLivro(l) {
    var prog = progressoLivro(l), status = statusLivro(l);
    var selo = status === "concluido" ? "Concluído" : status === "quero-ouvir" ? "Na lista" : "";
    var meta = "";
    if (settings.mostrarRestante !== false && status === "ouvindo" && restanteLivro(l))
      meta = '<span class="card-meta">' + icone("schedule") + esc(restanteLivro(l)) + "</span>";
    else if (l.formato)
      meta = '<span class="card-meta">' + icone("menu_book") + esc(String(l.formato).toUpperCase()) + "</span>";
    return '<button type="button" class="card-livro" data-livro="' + esc(l.id) + '" aria-label="' +
      esc(l.titulo || "Livro") + (l.autor ? ", de " + esc(l.autor) : "") + '">' +
      capaHtml(l, selo) +
      '<span class="card-titulo">' + esc(l.titulo || "Sem título") + "</span>" +
      '<span class="card-autor">' + esc(l.autor || "Autor desconhecido") + "</span>" +
      (settings.mostrarProgresso !== false && prog > 0
        ? '<span class="barra-progresso" role="progressbar" aria-valuenow="' + Math.round(prog * 100) +
          '" aria-valuemin="0" aria-valuemax="100" aria-label="Progresso"><i style="width:' + Math.round(prog * 100) + '%"></i></span>'
        : "") + meta + "</button>";
  }
  function ordenar(lista) {
    var ord = fold(settings.ordenacao || "recentes");
    var copia = lista.slice();
    if (ord.indexOf("titulo") >= 0 || ord.indexOf("alfabet") >= 0)
      copia.sort(function (a, b) { return fold(a.titulo).localeCompare(fold(b.titulo), "pt-BR"); });
    else if (ord.indexOf("autor") >= 0)
      copia.sort(function (a, b) { return fold(a.autor).localeCompare(fold(b.autor), "pt-BR"); });
    else if (ord.indexOf("progresso") >= 0)
      copia.sort(function (a, b) { return progressoLivro(b) - progressoLivro(a); });
    else
      copia.sort(function (a, b) {
        return (b.ultimoPlay || b.ultimoAcesso || b.adicionadoEm || 0) - (a.ultimoPlay || a.ultimoAcesso || a.adicionadoEm || 0);
      });
    return copia;
  }
  async function recarregarLivros() {
    try { livros = (DB && (await DB.allBooks())) || []; }
    catch (e) { livros = []; toast("Não consegui ler a biblioteca neste navegador."); }
    return livros;
  }
  function livroPorId(id) { return livros.filter(function (l) { return String(l.id) === String(id); })[0]; }
  /* Voz baixada tem que só reproduzir: ao abrir o app/livro ou
     importar, aquece o motor e pré-gera os primeiros pedaços da
     posição atual em fundo (tempo ocioso, sem travar a tela).
     Quando a pessoa toca em ouvir, o áudio já está pronto. */
  function aquecerVozEmFundo(livro) {
    if (!Player || !Player.aquecer) return;
    var alvo = livro || livros.slice().sort(function (a, b) {
      return (b.ultimoPlay || b.adicionadoEm || 0) -
        (a.ultimoPlay || a.adicionadoEm || 0);
    })[0] || null;
    var rodar = function () { Player.aquecer(alvo).catch(function () {}); };
    if (window.requestIdleCallback) requestIdleCallback(rodar, { timeout: 1500 });
    else setTimeout(rodar, 250);
  }

  /* ---------------- conta: e-mail/senha e Google ---------------- */
  var loginModo = "entrar"; // entrar | criar
  function conta() { return settings.conta || {}; }
  function entrar(contaNova) {
    settings.conta = Object.assign({}, conta(), contaNova, { logado: true });
    salvarSettings();
    $("#tela-login").hidden = true;
    $("#app").hidden = false;
    atualizarAvatar();
    navegar("biblioteca");
    aquecerVozEmFundo();
  }
  function entrarComPerfil(perfil) {
    var anterior = conta();
    if (anterior.userId && perfil.userId && anterior.userId !== perfil.userId) {
      definirFotoLocal(null);
      if (DB) DB.deleteProfilePhoto().catch(function () {});
    }
    entrar({
      nome: perfil.nome || "", email: perfil.email || "",
      foto: fotoSegura(perfil.fotoGoogle || perfil.foto) ? (perfil.fotoGoogle || perfil.foto) : "",
      fotoGoogle: fotoSegura(perfil.fotoGoogle || perfil.foto) ? (perfil.fotoGoogle || perfil.foto) : "",
      bio: perfil.bio || "", cidade: perfil.cidade || "",
      nascimento: perfil.nascimento || "",
      fotoOrigem: perfil.fotoOrigem || "",
      fotoDriveId: perfil.fotoDriveId || "", fotoDrivePendente: "", fotoForma: perfil.fotoForma || "circulo",
      teste: false, expiraEm: 0,
      userId: perfil.userId || "", provedor: perfil.provedor || "email"
    });
    carregarFotoLocal();
  }
  function contaLimpa() {
    return { logado: false, expiraEm: 0, userId: "", provedor: "", nome: "",
      email: "", foto: "", fotoGoogle: "", bio: "", cidade: "", nascimento: "",
      fotoOrigem: "", fotoDriveId: "", fotoDrivePendente: "", fotoForma: "circulo", teste: false };
  }
  async function sair() {
    if (conta().fotoOrigem === "local" && fotoPerfilBlob) {
      var escolha = await dialogoEscolha(
        '<h2 id="dialogo-titulo">Sair da conta?</h2>' +
        "<p>Sua foto de perfil está guardada só neste aparelho. Ao sair, ela é apagada daqui " +
        "para outra pessoa não ver. Para manter, cancele e envie a foto para o seu Drive antes.</p>" +
        '<div class="acoes"><button type="button" class="btn btn-texto" id="sair-nao">Cancelar</button>' +
        '<button type="button" class="btn btn-primario" id="sair-sim">Sair mesmo assim</button></div>',
        [["#sair-sim", "sim"], ["#sair-nao", "nao"]]);
      if (escolha !== "sim") return;
    }
    if (playerAberto) fecharPlayer();
    if (Player) Player.stop();
    if (Drive) Drive.desconectarLocal();
    if (Conta && Conta.ativo()) { try { await Conta.sair(); } catch (e) {} }
    if (DB) { try { await DB.deleteProfilePhoto(); } catch (e) {} }
    definirFotoLocal(null);
    settings.conta = Object.assign({}, conta(), contaLimpa());
    salvarSettings();
    $("#app").hidden = true;
    $("#tela-login").hidden = false;
    prepararLogin();
  }
  function fotoSegura(url) {
    try {
      var parsed = new URL(String(url || ""));
      return parsed.protocol === "https:" &&
        /(^|\.)googleusercontent\.com$/.test(parsed.hostname.toLowerCase());
    } catch (e) { return false; }
  }
  function atualizarAvatar() {
    var btn = $("#btn-conta"), c = conta();
    if (!btn) return;
    btn.innerHTML = avatarHtml();
    btn.setAttribute("aria-label", c.nome ? "Abrir perfil de " + c.nome : "Abrir seu perfil");
  }
  function prepararLogin(avisoInicial) {
    var contaAtiva = !!(Conta && Conta.ativo());
    var aviso = $("#login-aviso"), btnTeste = $("#btn-modo-teste");
    var btnGoogle = $("#btn-google"), btnRetry = $("#btn-retry-conta");
    btnTeste.hidden = false;
    // Nada de botão que só falha: enquanto sonda o serviço de
    // conta, Google/e-mail ficam escondidos; se estiver pausado/
    // fora do ar, avisa em linguagem humana e o caminho é sem conta.
    btnGoogle.hidden = true;
    btnGoogle.disabled = false;
    btnRetry.hidden = true;
    var geracao = (prepararLogin._g = (prepararLogin._g || 0) + 1);
    var erroUrl = "";
    try {
      var q = new URLSearchParams(location.search);
      var h = new URLSearchParams(location.hash.replace(/^#/, ""));
      erroUrl = q.get("error_description") || h.get("error_description") ||
        q.get("error") || h.get("error") || "";
      if (erroUrl) history.replaceState(null, "", location.pathname);
    } catch (e) {}
    if (erroUrl && !avisoInicial) {
      avisoInicial = "O login não foi concluído. Tente de novo ou use sem conta.";
    }
    $("#login-form").hidden = true;
    $("#login-divisor").hidden = true;
    if (!contaAtiva) {
      aviso.textContent = avisoInicial || "";
      return;
    }
    aviso.textContent = avisoInicial || "Verificando o serviço de conta…";
    Conta.verificarServico().then(function (ok) {
      if ($("#tela-login").hidden || geracao !== prepararLogin._g) return;
      if (!ok) {
        aviso.textContent = (navigator.onLine === false
          ? "Você está sem conexão agora. "
          : "O serviço de conta está em manutenção agora. ") +
          "Use sem conta: seus livros, vozes e progresso neste aparelho continuam aqui.";
        btnRetry.hidden = false;
        return;
      }
      aviso.textContent = avisoInicial || "";
      btnGoogle.hidden = false;
      $("#login-form").hidden = false;
      $("#login-divisor").hidden = false;
    });
  }
  function definirModoLogin(modo) {
    loginModo = modo;
    $("#aba-entrar").setAttribute("aria-pressed", String(modo === "entrar"));
    $("#aba-criar").setAttribute("aria-pressed", String(modo === "criar"));
    $("#campo-nome").hidden = modo !== "criar";
    $("#login-submit").textContent = modo === "criar" ? "Criar conta" : "Entrar";
    $("#login-senha").setAttribute("autocomplete",
      modo === "criar" ? "new-password" : "current-password");
    $("#login-esqueci").hidden = modo !== "entrar";
  }
  function ligarLogin() {
    $("#btn-google").addEventListener("click", async function () {
      var aviso = $("#login-aviso"), btn = $("#btn-google");
      btn.disabled = true;
      aviso.textContent = "Abrindo o seletor de conta do Google…";
      try { await Conta.entrarGoogleOAuth(); }
      catch (e) {
        btn.disabled = false;
        aviso.textContent = e && e.message ? e.message
          : "Não consegui abrir o login do Google. Tente de novo.";
      }
    });
    $("#btn-retry-conta").addEventListener("click", function () { prepararLogin(); });
    $("#aba-entrar").addEventListener("click", function () { definirModoLogin("entrar"); });
    $("#aba-criar").addEventListener("click", function () { definirModoLogin("criar"); });
    $("#login-form").addEventListener("submit", async function (e) {
      e.preventDefault();
      var aviso = $("#login-aviso");
      var btn = $("#login-submit");
      var email = $("#login-email").value;
      var senha = $("#login-senha").value;
      btn.disabled = true;
      aviso.textContent = loginModo === "criar" ? "Criando sua conta…" : "Entrando…";
      try {
        if (loginModo === "criar") {
          var resultado = await Conta.criarConta($("#login-nome").value, email, senha);
          if (resultado.precisaConfirmarEmail) {
            aviso.textContent =
              "Conta criada. Confirme pelo link que enviamos para o seu e-mail " +
              "e depois entre aqui.";
            definirModoLogin("entrar");
          } else {
            entrarComPerfil(resultado.perfil);
            toast("Conta criada. Suas estatísticas ficam registradas nela.");
          }
        } else {
          var perfil = await Conta.entrarEmail(email, senha);
          entrarComPerfil(perfil);
          toast("Bem-vindo(a) de volta!");
        }
      } catch (erro) {
        aviso.textContent = erro && erro.message ? erro.message : "Não deu certo agora.";
      } finally {
        btn.disabled = false;
        $("#login-senha").value = "";
      }
    });
    $("#login-esqueci").addEventListener("click", async function () {
      var aviso = $("#login-aviso");
      var email = $("#login-email").value.trim();
      if (!email) {
        aviso.textContent = "Digite seu e-mail acima e toque em “Esqueci minha senha”.";
        $("#login-email").focus();
        return;
      }
      try {
        await Conta.recuperarSenha(email);
        aviso.textContent =
          "Se existir conta com esse e-mail, enviamos um link para criar uma senha nova.";
      } catch (erro) {
        aviso.textContent = erro && erro.message ? erro.message : "Não deu certo agora.";
      }
    });
  }
  function dialogoNovaSenha() {
    abrirDialogo("<h2>Criar senha nova</h2>" +
      "<p>Você chegou pelo link de recuperação. Defina a senha nova da sua conta.</p>" +
      '<label class="campo">Senha nova<input id="dlg-senha-nova" type="password" ' +
      'autocomplete="new-password" placeholder="Pelo menos 8 caracteres"></label>' +
      '<p id="dlg-senha-aviso" class="login-aviso" role="status"></p>' +
      '<div class="acoes"><button type="button" class="btn btn-primario" id="dlg-salvar-senha">' +
      icone("key") + " Salvar senha</button></div>");
    $("#dlg-salvar-senha").addEventListener("click", async function () {
      var campo = $("#dlg-senha-nova");
      try {
        await Conta.definirNovaSenha(campo.value);
        campo.value = "";
        fecharDialogo();
        toast("Senha nova salva.");
        var perfil = Conta.perfil();
        if (perfil && $("#app").hidden) entrarComPerfil(perfil);
      } catch (e) {
        campo.value = "";
        $("#dlg-senha-aviso").textContent = e && e.message ? e.message : "Não deu certo.";
      }
    });
  }

  /* ---------------- navegação ---------------- */
  function navegar(destino, id) {
    pararAmostras(); // amostra de voz não continua tocando em outra tela
    vista = destino;
    if (id != null) livroAtualId = id;
    $$("[data-nav]").forEach(function (b) {
      if (b.dataset.nav === destino) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    var main = $("#conteudo");
    if (destino === "biblioteca") renderBiblioteca(main);
    else if (destino === "busca") renderBusca(main);
    else if (destino === "vozes") renderVozes(main);
    else if (destino === "ajustes") renderAjustes(main);
    else if (destino === "perfil") renderPerfil(main);
    else if (destino === "detalhe") renderDetalhe(main);
    else if (destino === "importar") renderImportar(main);
    window.scrollTo({ top: 0 });
  }

  /* ---------------- biblioteca em prateleiras ---------------- */
  function prateleirasVisiveis() {
    return {
      continuar: settings.mostrarContinuar !== false,
      queroOuvir: settings.mostrarQuero !== false,
      recentes: settings.mostrarRecentes !== false,
      series: settings.mostrarSeries !== false,
      colecoes: settings.mostrarColecoes !== false,
      soTexto: settings.mostrarSoTexto !== false,
      concluidos: true
    };
  }
  function prateleiraHtml(chave, titulo, iconeNome, lista) {
    if (!lista.length) return "";
    var limite = limitePrateleira[chave] || paginaTamanho();
    var visiveis = lista.slice(0, limite);
    return '<section class="prateleira" aria-label="' + esc(titulo) + '">' +
      '<div class="prateleira-cabeca">' + icone(iconeNome) + "<h2>" + esc(titulo) + "</h2>" +
      '<div class="setas">' +
      '<button type="button" class="seta" data-rolar="-1" data-trilho="' + chave + '" aria-label="Ver anteriores em ' + esc(titulo) + '">' + icone("chevron_left") + "</button>" +
      '<button type="button" class="seta" data-rolar="1" data-trilho="' + chave + '" aria-label="Ver próximos em ' + esc(titulo) + '">' + icone("chevron_right") + "</button>" +
      "</div></div>" +
      '<div class="trilho" id="trilho-' + chave + '">' + visiveis.map(cardLivro).join("") +
      (lista.length > limite
        ? '<button type="button" class="btn btn-tonal mostrar-mais" data-mais="' + chave + '">' +
          icone("add") + " Mostrar mais (" + (lista.length - limite) + ")</button>"
        : "") +
      "</div></section>";
  }
  function renderBiblioteca(main) {
    var vis = prateleirasVisiveis();
    var continuar = ordenar(livros.filter(function (l) { return statusLivro(l) === "ouvindo"; }));
    var quero = ordenar(livros.filter(function (l) { return statusLivro(l) === "quero-ouvir"; }));
    var concluidos = ordenar(livros.filter(function (l) { return statusLivro(l) === "concluido"; }));
    var recentesTodos = ordenar(livros);
    var recentes = recentesTodos.slice(0, limitePrateleira.recentes || paginaTamanho());
    var colecoes = {};
    livros.forEach(function (l) { if (l.colecao) (colecoes[l.colecao] = colecoes[l.colecao] || []).push(l); });

    var html = '<div class="cabecalho-pagina"><p class="saudacao">' + saudacao() + "</p>" +
      "<h1>Sua biblioteca</h1><p>Retome de onde parou e descubra novas vozes.</p></div>";
    if (!livros.length) {
      html += '<div class="vazio">' + icone("library_books") +
        "<h2>Nenhum livro ainda</h2><p>Importe um EPUB, PDF, TXT, MD ou HTML da sua coleção e ele vira audiolivro aqui, " +
        "com capítulos, marcadores e leitura acompanhada por frase.</p>" +
        '<button type="button" class="btn btn-primario btn-grande" data-acao="importar">' +
        icone("upload") + " Importar meu primeiro livro</button></div>";
      main.innerHTML = html;
      return;
    }
    if (vis.continuar) html += prateleiraHtml("continuar", "Continuar ouvindo", "play_arrow", continuar);
    if (vis.queroOuvir) html += prateleiraHtml("quero", "Quero ouvir", "bookmark", quero);
    if (vis.colecoes) {
      Object.keys(colecoes).sort(function (a, b) { return a.localeCompare(b, "pt-BR"); }).forEach(function (nome, i) {
        html += prateleiraHtml("colecao-" + fold(nome).replace(/\W+/g, "-"), nome, "collections_bookmark", ordenar(colecoes[nome]));
      });
    }
    if (vis.series) {
      var series = {};
      livros.forEach(function (l) { if (l.serie) (series[l.serie] = series[l.serie] || []).push(l); });
      Object.keys(series).sort(function (a, b) { return a.localeCompare(b, "pt-BR"); }).forEach(function (nome) {
        var daSerie = series[nome].slice().sort(function (a, b) {
          return (Number(a.numeroSerie) || 0) - (Number(b.numeroSerie) || 0);
        });
        html += prateleiraHtml("serie-" + fold(nome).replace(/\W+/g, "-"), nome, "queue_music", daSerie);
      });
    }
    if (vis.soTexto) {
      var soTexto = ordenar(livros.filter(function (l) {
        return /^(txt|md|html|texto)$/i.test(String(l.formato || ""));
      }));
      html += prateleiraHtml("so-texto", "Só texto", "menu_book", soTexto);
    }
    if (vis.recentes && recentes.length) {
      html += '<section class="prateleira" aria-label="Recentes"><div class="prateleira-cabeca">' +
        icone("schedule") + "<h2>Recentes</h2></div><div class=\"lista-recentes\">" +
        recentes.map(function (l) {
          var quando = l.ultimoPlay || l.ultimoAcesso || l.adicionadoEm;
          var rotulo = quando ? new Date(quando).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }) : "";
          return '<button type="button" class="item-recente" data-livro="' + esc(l.id) + '">' +
            capaHtml(l) + '<span class="info"><b>' + esc(l.titulo || "Sem título") + "</b><span>" +
            esc(l.autor || "") + (rotulo ? " · " + rotulo : "") + "</span></span>" +
            icone("play_arrow") + "</button>";
        }).join("") +
        (recentesTodos.length > recentes.length
          ? '<button type="button" class="btn btn-tonal mostrar-mais" data-mais="recentes">' +
            icone("add") + " Mostrar mais (" + (recentesTodos.length - recentes.length) + ")</button>"
          : "") + "</div></section>";
    }
    if (vis.concluidos) html += prateleiraHtml("concluidos", "Concluídos", "check", concluidos);
    if (html.indexOf("prateleira") < 0)
      html += '<div class="vazio">' + icone("visibility") + "<h2>Prateleiras ocultas</h2>" +
        "<p>Você escondeu todas as prateleiras. Reative em Ajustes → Biblioteca.</p>" +
        '<button type="button" class="btn btn-tonal" data-nav="ajustes">Abrir ajustes</button></div>';
    main.innerHTML = html;
  }

  /* ---------------- busca com filtros ---------------- */
  function renderBusca(main) {
    var colecoes = [];
    livros.forEach(function (l) { if (l.colecao && colecoes.indexOf(l.colecao) < 0) colecoes.push(l.colecao); });
    var formatos = [];
    livros.forEach(function (l) { if (l.formato && formatos.indexOf(String(l.formato).toLowerCase()) < 0) formatos.push(String(l.formato).toLowerCase()); });
    if (busca.colecao !== "todas" && colecoes.indexOf(busca.colecao) < 0) busca.colecao = "todas";
    if (busca.formato !== "todos" && formatos.indexOf(busca.formato) < 0) busca.formato = "todos";
    main.innerHTML =
      '<div class="cabecalho-pagina"><h1>Busca</h1><p>Procure na sua biblioteca por título, autor, série ou coleção.</p></div>' +
      '<div class="busca-campo">' + icone("search") +
      '<input id="busca-texto" type="search" placeholder="Buscar título, autor ou série…" value="' + esc(busca.texto) +
      '" aria-label="Buscar na biblioteca" autocomplete="off"></div>' +
      '<div class="filtros" role="group" aria-label="Filtros">' +
      [["todos", "Todos"], ["ouvindo", "Ouvindo"], ["quero-ouvir", "Quero ouvir"], ["concluido", "Concluídos"]]
        .map(function (f) {
          return '<button type="button" class="chip" data-filtro-status="' + f[0] + '" aria-pressed="' +
            (busca.status === f[0]) + '">' + f[1] + "</button>";
        }).join("") +
      (colecoes.length
        ? '<select id="busca-colecao" class="select-inline" aria-label="Filtrar por coleção">' +
          '<option value="todas">Todas as coleções</option>' +
          colecoes.map(function (c) {
            return '<option value="' + esc(c) + '"' + (busca.colecao === c ? " selected" : "") + ">" + esc(c) + "</option>";
          }).join("") + "</select>"
        : "") +
      (formatos.length > 1
        ? '<select id="busca-formato" class="select-inline" aria-label="Filtrar por formato">' +
          '<option value="todos">Todos os formatos</option>' +
          formatos.map(function (f) {
            return '<option value="' + esc(f) + '"' + (busca.formato === f ? " selected" : "") + ">" + esc(f.toUpperCase()) + "</option>";
          }).join("") + "</select>"
        : "") +
      "</div><div id=\"busca-resultados\"></div>";
    var input = $("#busca-texto");
    input.addEventListener("input", function () { busca.texto = input.value; atualizarResultadosBusca(); });
    $$("[data-filtro-status]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        busca.status = b.dataset.filtroStatus;
        $$("[data-filtro-status]", main).forEach(function (x) {
          x.setAttribute("aria-pressed", String(x === b));
        });
        atualizarResultadosBusca();
      });
    });
    var selC = $("#busca-colecao"), selF = $("#busca-formato");
    if (selC) selC.addEventListener("change", function () { busca.colecao = selC.value; atualizarResultadosBusca(); });
    if (selF) selF.addEventListener("change", function () { busca.formato = selF.value; atualizarResultadosBusca(); });
    atualizarResultadosBusca();
    if (window.innerWidth > 760) input.focus();
  }
  function atualizarResultadosBusca() {
    var alvo = $("#busca-resultados");
    if (!alvo) return;
    var q = fold(busca.texto);
    var achados = ordenar(livros.filter(function (l) {
      if (busca.status !== "todos" && statusLivro(l) !== busca.status) return false;
      if (busca.colecao !== "todas" && l.colecao !== busca.colecao) return false;
      if (busca.formato !== "todos" && String(l.formato || "").toLowerCase() !== busca.formato) return false;
      if (!q) return true;
      return fold([l.titulo, l.autor, l.serie, l.colecao, l.editora].join(" ")).indexOf(q) >= 0;
    }));
    if (achados.length) {
      alvo.innerHTML = '<p class="card-meta" style="margin-bottom:16px">' + achados.length +
        (achados.length === 1 ? " livro encontrado" : " livros encontrados") + '</p><div class="grade">' +
        achados.map(cardLivro).join("") + "</div>";
      return;
    }
    alvo.innerHTML = !livros.length
      ? '<div class="vazio">' + icone("library_books") + "<h2>Sua biblioteca está vazia</h2>" +
        "<p>Importe um livro e ele aparece aqui na busca.</p>" +
        '<button type="button" class="btn btn-primario" data-acao="importar">' +
        icone("upload") + " Importar livro</button></div>"
      : '<div class="vazio">' + icone("search") + "<h2>Nada por aqui</h2>" +
        "<p>Nenhum livro bate com essa busca e filtros. Tente outro termo ou limpe os filtros.</p>" +
        '<button type="button" class="btn btn-primario" id="busca-limpar">Limpar busca e filtros</button></div>';
    var limpar = $("#busca-limpar", alvo);
    if (limpar) limpar.addEventListener("click", function () {
      busca = { texto: "", status: "todos", colecao: "todas", formato: "todos" };
      renderBusca($("#conteudo"));
      var campo = $("#busca-texto");
      if (campo) campo.focus();
    });
  }

  /* ---------------- detalhe do livro ---------------- */
  // Controle "ouvir tudo × recomendada" das seções fora da história
  // (só aparece quando o livro tem alguma seção identificada).
  function htmlControleSecoes(livro, capitulos) {
    var infos = (capitulos || []).map(function (c, i) {
      return infoSecaoCapitulo(livro, capitulos, i);
    });
    var relevantes = infos.filter(function (info) {
      return info && !info.protegido && info.confianca >= 60;
    });
    if (!relevantes.length) return "";
    var puladas = relevantes.filter(function (info) {
      return info.decisao === "pular";
    }).length;
    var modo = livro.modoSecoes || null;
    return '<p class="sub">' +
      (puladas
        ? puladas + (puladas === 1 ? " seção será pulada" : " seções serão puladas") +
          " na leitura (créditos, sumário e afins). "
        : "Seções fora da história identificadas neste livro. ") +
      "Nada é apagado: toque numa seção pulada para ouvir mesmo assim, " +
      "ou troque a escolha dela aqui. Prólogo e epílogo sempre reproduzem.</p>" +
      '<div class="acoes-linha secoes-modo" role="group" ' +
      'aria-label="Como tratar créditos, sumário e outras seções">' +
      '<button type="button" class="btn ' +
      (modo === "recomendada" ? "btn-primario" : "btn-tonal") +
      '" data-secoes-modo="recomendada" aria-pressed="' +
      (modo === "recomendada") + '">Recomendada</button>' +
      '<button type="button" class="btn ' +
      (modo === "tudo" ? "btn-primario" : "btn-tonal") +
      '" data-secoes-modo="tudo" aria-pressed="' +
      (modo === "tudo") + '">Ouvir tudo</button>' +
      (modo ? "" : '<span class="card-meta">Sem revisão neste livro: ' +
        "pergunto na primeira vez que chegar numa dessas seções.</span>") +
      "</div>";
  }
  async function renderDetalhe(main) {
    var l = livroPorId(livroAtualId);
    if (!l) { navegar("biblioteca"); return; }
    main.innerHTML = '<p class="card-meta">' + icone("schedule") + " Carregando…</p>";
    var capitulos = [], marcadores = [];
    try { capitulos = (DB && (await DB.getChapters(l.id))) || []; } catch (e) { capitulos = []; }
    try { marcadores = (DB && (await DB.bookmarks(l.id))) || []; } catch (e) { marcadores = []; }
    var originalMeta = null;
    try { originalMeta = DB && DB.getOriginalMeta ? await DB.getOriginalMeta(l.id) : null; } catch (e) {}
    capitulosDetalhe = capitulos;
    if (vista !== "detalhe" || String(livroAtualId) !== String(l.id)) return;
    aquecerVozEmFundo(l); // abrir o livro já prepara a voz p/ o play
    var pos = posicaoLivro(l), prog = progressoLivro(l), status = statusLivro(l);
    var totalFrases = capitulos.reduce(function (s, c) { return s + ((c.frases || []).length); }, 0);
    var etiquetas = [];
    if (l.serie) etiquetas.push(l.serie + (l.numeroSerie ? " · livro " + l.numeroSerie : ""));
    if (l.editora) etiquetas.push(l.editora + (l.ano ? " · " + l.ano : ""));
    else if (l.ano) etiquetas.push(String(l.ano));
    if (l.paginas) etiquetas.push(l.paginas + (l.paginas === 1 ? " página" : " páginas"));
    if (l.formato) etiquetas.push(String(l.formato).toUpperCase());
    if (capitulos.length) etiquetas.push(capitulos.length + (capitulos.length === 1 ? " capítulo" : " capítulos"));
    if (totalFrases) etiquetas.push("≈ " + fmtDuracao(totalFrases * 0.07 / (l.velocidade || settings.velocidadePadrao || 1)) + " de narração");
    var colecoes = [];
    livros.forEach(function (x) { if (x.colecao && colecoes.indexOf(x.colecao) < 0) colecoes.push(x.colecao); });

    main.innerHTML =
      '<button type="button" class="btn btn-texto" data-nav="biblioteca" style="margin-bottom:14px">' +
      icone("arrow_back") + " Biblioteca</button>" +
      '<div class="detalhe-hero"><div class="detalhe-capa">' + capaHtml(l) + "</div>" +
      '<div class="detalhe-info"><h1>' + esc(l.titulo || "Sem título") + "</h1>" +
      '<p class="detalhe-autor">' + esc(l.autor || "Autor desconhecido") + "</p>" +
      '<div class="etiquetas">' + etiquetas.map(function (e) {
        return '<span class="etiqueta">' + esc(e) + "</span>";
      }).join("") + "</div>" +
      (prog > 0 ? '<div><div class="barra-progresso" role="progressbar" aria-valuenow="' + Math.round(prog * 100) +
        '" aria-valuemin="0" aria-valuemax="100" aria-label="Progresso"><i style="width:' + Math.round(prog * 100) +
        '%"></i></div><p class="card-meta" style="margin-top:6px">' + Math.round(prog * 100) + "% ouvido" +
        (restanteLivro(l) ? " · " + esc(restanteLivro(l)) : "") +
        " · ponto salvo: capítulo " + (pos.capitulo + 1) +
        " · frase " + (pos.frase + 1) + "</p></div>" : "") +
      (l.sinopse ? '<p class="sinopse">' + esc(l.sinopse) + "</p>" : "") +
      '<div class="acoes-linha">' +
      '<button type="button" class="btn btn-primario btn-grande" id="btn-ouvir">' + icone("play_arrow", "fill") +
      (prog > 0 && status !== "concluido"
        ? (settings.retomarAoAbrir === false ? " Ouvir do começo" : " Continuar ouvindo")
        : " Ouvir agora") + "</button>" +
      '<button type="button" class="btn btn-tonal" id="btn-editar">' + icone("edit") + " Editar</button>" +
      '<button type="button" class="btn btn-perigo" id="btn-excluir">' + icone("delete") + " Excluir</button></div>" +
      '<div class="grade-campos" style="margin-top:6px">' +
      '<label class="campo">Status<select id="det-status">' +
      [["quero-ouvir", "Quero ouvir"], ["ouvindo", "Ouvindo"], ["concluido", "Concluído"]].map(function (o) {
        return '<option value="' + o[0] + '"' + (status === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
      }).join("") + "</select></label>" +
      '<label class="campo">Coleção<input id="det-colecao" list="lista-colecoes" value="' + esc(l.colecao || "") +
      '" placeholder="Ex.: Ficção, Estudos…"><datalist id="lista-colecoes">' +
      colecoes.map(function (c) { return '<option value="' + esc(c) + '">'; }).join("") + "</datalist></label>" +
      '<label class="campo">Velocidade deste livro<select id="det-velocidade">' +
      [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2].map(function (v) {
        var atual = Number(l.velocidade || settings.velocidadePadrao || 1);
        return '<option value="' + v + '"' + (Math.abs(atual - v) < 0.01 ? " selected" : "") + ">" +
          String(v).replace(".", ",") + "×</option>";
      }).join("") + "</select></label></div></div></div>" +

      '<section class="cartao"><h2>' + icone("backup") + " Arquivo original e backup</h2>" +
      (originalMeta
        ? '<p class="sub">Original guardado neste aparelho: <b>' + esc(originalMeta.nome || "arquivo do livro") +
          "</b> (" + fmtMB(originalMeta.tamanho) + ")." +
          (originalMeta.backupEm
            ? " Backup no Drive feito em " +
              new Date(originalMeta.backupEm).toLocaleDateString("pt-BR") + "."
            : " Ainda sem backup no Drive.") + "</p>" +
          '<div class="acoes-linha">' +
          '<button type="button" class="btn btn-tonal" id="btn-remover-original">' +
          icone("delete") + " Remover original deste aparelho</button></div>" +
          '<p class="sub">Remover o original libera espaço e não apaga o livro nem a cópia no Drive; ' +
          "só impede um novo backup até anexar de novo.</p>"
        : '<p class="sub">Este livro está sem o arquivo original neste aparelho, ' +
          "então ainda não dá para fazer backup dele no Drive. Anexe o arquivo original — " +
          "progresso, marcadores e capítulos não mudam.</p>" +
          '<div class="acoes-linha"><button type="button" class="btn btn-tonal" id="btn-anexar-original">' +
          icone("upload_file") + " Anexar arquivo original</button></div>") +
      "</section>" +

      '<section class="cartao"><h2>' + icone("download") + " Ouvir offline, sem espera</h2>" +
      '<p class="sub">Preparo o áudio agora com a voz escolhida e guardo neste ' +
      "aparelho, com progresso na tela: dá para pausar, continuar depois " +
      "(inclusive após fechar a página) e ouvir o parcial pronto enquanto " +
      "o resto termina. Depois é só tocar o arquivo: sem síntese na hora, " +
      "sem engasgo, funciona em modo avião. Ocupa espaço (cerca de 3 MB " +
      "por minuto de narração em WAV) — a estimativa exata aparece antes " +
      "de começar, e dá para apagar em Vozes quando quiser.</p>" +
      '<div class="acoes-linha">' +
      '<button type="button" class="btn btn-tonal" data-preparar="janela">' +
      icone("schedule") + " Preparar janela de 4 min</button>" +
      '<button type="button" class="btn btn-tonal" data-preparar="capitulo">' +
      icone("download") + " Preparar capítulo atual</button>" +
      '<button type="button" class="btn btn-tonal" data-preparar="livro">' +
      icone("download") + " Preparar livro inteiro</button></div>" +
      '<p class="card-meta" id="pregerar-status" aria-live="polite"></p></section>' +

      '<section class="cartao"><h2>' + icone("auto_stories") +
      " Narração expressiva no Colab (opcional)</h2>" +
      '<p class="sub">Para a voz expressiva original (Marina/Rafael) narrar este ' +
      "livro inteiro: exporte as tarefas, rode o caderno gratuito do Colab na sua " +
      "conta Google e importe o pacote de áudio de volta. O áudio entra no cache " +
      "deste aparelho e toca offline, sem processar nada na hora. Capítulo leva " +
      "minutos no Colab; livro inteiro, em sessões.</p>" +
      '<label class="campo">Voz expressiva<select id="colab-voz">' +
      '<option value="vox:marina">Marina Expressiva</option>' +
      '<option value="vox:rafael">Rafael Expressivo</option></select></label>' +
      '<div class="acoes-linha">' +
      '<button type="button" class="btn btn-tonal" data-colab-exportar="capitulo">' +
      icone("download") + " Exportar capítulo p/ Colab</button>" +
      '<button type="button" class="btn btn-tonal" data-colab-exportar="livro">' +
      icone("download") + " Exportar livro p/ Colab</button>" +
      '<button type="button" class="btn btn-primario" id="btn-colab-importar">' +
      icone("upload_file") + " Importar pacote de áudio</button></div>" +
      '<p class="card-meta" id="colab-status" aria-live="polite"></p></section>' +

      '<section class="cartao"><h2>' + icone("playlist_play") + " Capítulos</h2>" +
      htmlControleSecoes(l, capitulos) +
      (capitulos.length
        ? capitulos.map(function (c, i) {
            var info = infoSecaoCapitulo(l, capitulos, i);
            var alternar = info && !info.protegido && info.confianca >= 60
              ? '<button type="button" class="btn btn-texto btn-secao" data-secao-alternar="' + i +
                '" aria-label="' + (info.decisao === "pular"
                  ? "Não pular " : "Pular na leitura ") +
                esc(c.titulo || "Capítulo " + (i + 1)) + '">' +
                (info.decisao === "pular" ? "Não pular" : "Pular na leitura") + "</button>"
              : "";
            return '<div class="capitulo-linha"><button type="button" class="capitulo-item' +
              (i === pos.capitulo && prog > 0 ? " atual" : "") +
              '" data-capitulo="' + i + '"><span class="num">' + (i + 1) + '</span><span class="info"><b>' +
              esc(c.titulo || "Capítulo " + (i + 1)) + "</b><span>" + ((c.frases || []).length) + (((c.frases || []).length) === 1 ? " frase" : " frases") + " · ≈ " +
              fmtDuracao((c.frases || []).length * 0.07) + "</span>" + seloSecaoHtml(info) +
              "</span>" + icone("play_arrow") + "</button>" + alternar + "</div>";
          }).join("")
        : '<p class="sub">Nenhum capítulo guardado para este livro. Reimporte o arquivo se algo falhou.</p>') +
      "</section>" +

      '<section class="cartao"><h2>' + icone("bookmarks") + " Marcadores</h2>" +
      (marcadores.length
        ? marcadores.map(function (m) {
            return '<div class="marcador-item">' + icone("bookmark") + '<div class="info"><b>' +
              esc((capitulos[m.capitulo] && capitulos[m.capitulo].titulo) || "Capítulo " + ((m.capitulo || 0) + 1)) +
              "</b>" + (m.nota ? "<div>" + esc(m.nota) + "</div>" : "") +
              (m.trecho ? '<div class="trecho">“' + esc(m.trecho) + '”</div>' : "") +
              '<div class="acoes-linha" style="margin-top:8px">' +
              '<button type="button" class="btn btn-tonal" data-marcador-ouvir="' + esc(m.id) + '">' +
              icone("play_arrow") + " Ouvir daqui</button>" +
              '<button type="button" class="btn btn-texto" data-marcador-excluir="' + esc(m.id) + '">' +
              icone("delete") + " Apagar</button></div></div></div>";
          }).join("")
        : '<p class="sub">Nenhum marcador ainda. Durante a reprodução, toque em “Marcar” para guardar um trecho com nota.</p>') +
      "</section>";

    // Sem posição explícita: tocarLivro/Player respeitam o ajuste
    // "Retomar de onde parou" (retoma ou começa do início).
    $("#btn-ouvir").addEventListener("click", function () { tocarLivro(l); });
    $$("[data-preparar]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        abrirPreparacao(l, b.dataset.preparar);
      });
    });
    aoMudarPreparacao(estadoPlayer());
    $$("[data-colab-exportar]", main).forEach(function (b) {
      b.addEventListener("click", async function () {
        try {
          var voz = ($("#colab-voz", main) || {}).value || "vox:marina";
          var pacote = await Player.exportarTarefasColab(l, b.dataset.colabExportar, voz);
          var blob = new Blob([JSON.stringify(pacote)], { type: "application/json" });
          var a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = "audiolivros-colab-" +
            (b.dataset.colabExportar === "livro" ? "livro" : "capitulo") + ".json";
          a.click();
          setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
          toast(pacote.tarefas.length + " frases exportadas. Rode o caderno do Colab e importe o pacote de volta.");
        } catch (e) { toast(erroAmigavel(e, "Não consegui exportar agora.")); }
      });
    });
    var btnColabImportar = $("#btn-colab-importar", main);
    if (btnColabImportar) btnColabImportar.addEventListener("click", function () {
      $("#input-pacote-colab").click();
    });
    $("#btn-excluir").addEventListener("click", function () { confirmarExcluir(l); });
    $("#btn-editar").addEventListener("click", function () { dialogoEditar(l); });
    var btnAnexar = $("#btn-anexar-original");
    if (btnAnexar) btnAnexar.addEventListener("click", function () {
      livroAnexarOriginalId = l.id;
      $("#input-original").click();
    });
    var btnRemoverOriginal = $("#btn-remover-original");
    if (btnRemoverOriginal) btnRemoverOriginal.addEventListener("click", async function () {
      await DB.deleteOriginal(l.id);
      toast("Arquivo original removido deste aparelho.");
      renderDetalhe(main);
    });
    $("#det-status").addEventListener("change", async function (e) {
      l.status = statusParaSalvar(e.target.value);
      await DB.putBook(l); toast("Status atualizado."); renderDetalhe(main);
    });
    $("#det-colecao").addEventListener("change", async function (e) {
      l.colecao = e.target.value.trim();
      await DB.putBook(l); toast(l.colecao ? "Movido para “" + l.colecao + "”." : "Coleção removida.");
    });
    $("#det-velocidade").addEventListener("change", async function (e) {
      l.velocidade = Number(e.target.value);
      await DB.putBook(l);
      if (Player && Player.state && String(Player.state.bookId) === String(l.id)) Player.setSpeed(l.velocidade);
      toast("Velocidade do livro: " + e.target.value.replace(".", ",") + "×.");
    });
    $$("[data-capitulo]", main).forEach(function (b) {
      b.addEventListener("click", function () { tocarLivro(l, Number(b.dataset.capitulo), 0); });
    });
    $$("[data-secao-alternar]", main).forEach(function (b) {
      b.addEventListener("click", async function () {
        var i = Number(b.dataset.secaoAlternar);
        var info = infoSecaoCapitulo(l, capitulos, i);
        var nova = info && info.decisao === "pular" ? "ouvir" : "pular";
        await definirEscolhaSecao(l, i, nova);
        toast(nova === "pular"
          ? "“" + (capitulos[i].titulo || "Seção") +
            "” será pulado na leitura — continua aqui para ouvir quando quiser."
          : "“" + (capitulos[i].titulo || "Seção") + "” não será mais pulado.");
        renderDetalhe(main);
      });
    });
    $$("[data-secoes-modo]", main).forEach(function (b) {
      b.addEventListener("click", async function () {
        var modo = b.dataset.secoesModo;
        await definirModoSecoes(l, modo, modo === "tudo");
        toast(modo === "tudo"
          ? "Vou ouvir tudo, incluindo créditos e sumário."
          : "Leitura recomendada: pulo as seções fora da história, avisando.");
        renderDetalhe(main);
      });
    });
    $$("[data-marcador-ouvir]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        var m = marcadores.filter(function (x) { return String(x.id) === b.dataset.marcadorOuvir; })[0];
        if (m) tocarLivro(l, m.capitulo || 0, m.frase || 0);
      });
    });
    $$("[data-marcador-excluir]", main).forEach(function (b) {
      b.addEventListener("click", async function () {
        await DB.deleteBookmark(Number(b.dataset.marcadorExcluir));
        toast("Marcador apagado."); renderDetalhe(main);
      });
    });
  }
  function confirmarExcluir(l) {
    abrirDialogo("<h2>Excluir “" + esc(l.titulo || "este livro") + "”?</h2>" +
      "<p>O livro, os capítulos e os marcadores saem da biblioteca deste navegador. Não dá para desfazer.</p>" +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Cancelar</button>' +
      '<button type="button" class="btn btn-perigo" id="dlg-excluir">' + icone("delete") + " Excluir</button></div>");
    $("#dlg-excluir").addEventListener("click", async function () {
      if (Player && Player.state && String(Player.state.bookId) === String(l.id)) Player.stop();
      await DB.deleteBook(l.id);
      if (urlsCapa[l.id]) { URL.revokeObjectURL(urlsCapa[l.id]); delete urlsCapa[l.id]; }
      fecharDialogo();
      await recarregarLivros();
      toast("Livro excluído.");
      navegar("biblioteca");
    });
  }
  function dialogoEditar(l) {
    abrirDialogo("<h2>Editar livro</h2>" +
      '<div class="grade-campos">' +
      campoTexto("ed-titulo", "Título", l.titulo) + campoTexto("ed-autor", "Autor", l.autor) +
      campoTexto("ed-serie", "Série", l.serie) + campoTexto("ed-numero", "Nº na série", l.numeroSerie) +
      campoTexto("ed-editora", "Editora", l.editora) + campoTexto("ed-ano", "Ano", l.ano) +
      campoTexto("ed-isbn", "ISBN", l.isbn) + "</div>" +
      '<label class="campo" style="margin-top:14px">Sinopse<textarea id="ed-sinopse" rows="4">' +
      esc(l.sinopse || "") + "</textarea></label>" +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Cancelar</button>' +
      '<button type="button" class="btn btn-primario" id="dlg-salvar">' + icone("check") + " Salvar</button></div>");
    $("#dlg-salvar").addEventListener("click", async function () {
      l.titulo = $("#ed-titulo").value.trim() || l.titulo;
      l.autor = $("#ed-autor").value.trim();
      l.serie = $("#ed-serie").value.trim();
      l.numeroSerie = $("#ed-numero").value.trim();
      l.editora = $("#ed-editora").value.trim();
      l.ano = $("#ed-ano").value.trim();
      l.isbn = $("#ed-isbn").value.trim();
      l.sinopse = $("#ed-sinopse").value.trim();
      await DB.putBook(l);
      fecharDialogo(); toast("Livro atualizado.");
      renderDetalhe($("#conteudo"));
    });
  }
  function campoTexto(id, rotulo, valor) {
    return '<label class="campo">' + rotulo + '<input id="' + id + '" value="' + esc(valor || "") + '"></label>';
  }


  /* ---------------- arquivo original (backup no Drive) ---------------- */
  function fmtMB(bytes) {
    var b = Number(bytes) || 0;
    if (b < 1000000) return (b > 0 ? Math.max(1, Math.round(b / 1000)) : 0) + " KB";
    var mb = b / 1000000;
    if (mb >= 1000) return (mb / 1000).toFixed(1).replace(".", ",") + " GB";
    return (mb >= 10 ? Math.round(mb) : mb.toFixed(1).replace(".", ",")) + " MB";
  }
  async function sha256Hex(blob) {
    try {
      if (!window.crypto || !crypto.subtle) return "";
      var buf = await blob.arrayBuffer();
      var hash = await crypto.subtle.digest("SHA-256", buf);
      return Array.prototype.map.call(new Uint8Array(hash), function (b) {
        return ("0" + b.toString(16)).slice(-2);
      }).join("");
    } catch (e) { return ""; }
  }
  async function guardarOriginal(livroId, file, sha256) {
    if (!DB || !DB.putOriginal || !file) return false;
    try {
      await DB.putOriginal(livroId, {
        nome: file.name || "",
        tipo: file.type || "",
        tamanho: file.size || 0,
        sha256: sha256 || await sha256Hex(file),
        guardadoEm: Date.now(),
        driveFileId: "",
        backupEm: 0
      }, file);
      return true;
    } catch (e) {
      toast("O arquivo original não coube neste aparelho.");
      return false;
    }
  }

  /* ---------------- importar (metadados SEMPRE confirmados) ---------------- */
  function renderImportar(main) {
    if (importacao && importacao.parsed) { renderConfirmarImportacao(main); return; }
    main.innerHTML =
      '<div class="cabecalho-pagina"><h1>Importar livro</h1>' +
      "<p>Adicione um arquivo para gerar o áudio. O livro fica neste navegador.</p></div>" +
      '<div class="zona-soltar" id="zona-soltar">' + icone("upload_file") +
      "<h2>Arraste o arquivo aqui</h2>" +
      '<div class="formatos"><span class="formato">EPUB<small>Livro digital</small></span>' +
      '<span class="formato">PDF<small>Documento</small></span>' +
      '<span class="formato">TXT<small>Texto puro</small></span>' +
      '<span class="formato">MD<small>Markdown</small></span>' +
      '<span class="formato">HTML<small>Página salva</small></span></div>' +
      '<button type="button" class="btn btn-primario btn-grande" id="btn-escolher-arquivo">' +
      icone("upload") + " Escolher arquivo</button>" +
      "<p class=\"card-meta\">Depois de ler o arquivo, a busca de capa e dados é automática (só título, autor ou ISBN saem); você confirma tudo antes de salvar — sempre.</p></div>" +
      '<p id="importar-status" class="aviso" hidden></p>';
    var zona = $("#zona-soltar");
    $("#btn-escolher-arquivo").addEventListener("click", function () { $("#input-arquivo").click(); });
    ["dragenter", "dragover"].forEach(function (ev) {
      zona.addEventListener(ev, function (e) { e.preventDefault(); zona.classList.add("arrastando"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      zona.addEventListener(ev, function (e) { e.preventDefault(); zona.classList.remove("arrastando"); });
    });
    zona.addEventListener("drop", function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) processarArquivo(f);
    });
  }
  async function processarArquivo(file) {
    navegar("importar");
    var status = $("#importar-status");
    function avisar(txt, iconeNome) { if (status) { status.hidden = false; status.innerHTML = icone(iconeNome || "schedule") + esc(txt); } }
    avisar("Lendo “" + file.name + "”…");
    try {
      if (!Importer) throw new Error("Importador indisponível.");
      var sha256 = await sha256Hex(file);
      if (sha256 && DB && DB.allOriginalMeta) {
        var originais = await DB.allOriginalMeta().catch(function () { return []; });
        var duplicado = originais.filter(function (o) { return o.sha256 === sha256; })[0];
        if (duplicado) {
          var existente = livroPorId(duplicado.livroId);
          var escolha = await dialogoEscolha(
            "<h2>Esse livro já está na biblioteca</h2>" +
            "<p>“" + esc(existente ? existente.titulo : file.name) +
            "” já foi importado deste mesmo arquivo.</p>" +
            '<div class="acoes"><button type="button" class="btn btn-texto" id="dup-cancelar">Cancelar</button>' +
            '<button type="button" class="btn btn-tonal" id="dup-mesmo">Importar mesmo assim</button>' +
            '<button type="button" class="btn btn-primario" id="dup-abrir">Abrir o que já tenho</button></div>',
            [["#dup-cancelar", "cancelar"], ["#dup-mesmo", "mesmo"], ["#dup-abrir", "abrir"]]);
          if (escolha === "cancelar") { navegar("biblioteca"); return; }
          if (escolha === "abrir" && existente) { navegar("detalhe", existente.id); return; }
        }
      }
      var parsed = await Importer.parseFile(file);
      avisar("Buscando capa e dados do livro automaticamente — você confirma antes de salvar…");
      var candidatos = [];
      if (Metadata && podeBuscarMetadados()) {
        try { candidatos = (await Metadata.candidates(parsed.titulo, parsed.autor, parsed.isbn)) || []; }
        catch (e) { candidatos = []; }
      } else if (settings.metadadosSoWifi) {
        parsed.avisos = (parsed.avisos || []).concat(
          "Metadados não buscados: o ajuste \u201csó no Wi-Fi\u201d está ligado e a conexão " +
          "parece ser de celular (ou está sem internet). Confira os dados do arquivo na mão.");
      }
      // Revisão das seções fora da história: recomendada por padrão
      // (>=85% pula, 60–84% ouve), tudo visível e trocável antes
      // de salvar. "Ouvir tudo" desliga os pulos.
      var escolhasSecoes = {};
      (parsed.capitulos || []).forEach(function (c, i) {
        if (c.secao && !c.secao.protegido && c.secao.confianca >= 60 && Secoes) {
          escolhasSecoes[String(i)] = Secoes.escolhaPadraoRecomendada(c.secao);
        }
      });
      importacao = { parsed: parsed, candidatos: candidatos, escolhido: -1, arquivo: file.name,
        arquivoFile: file, sha256: sha256,
        modoSecoes: "recomendada", escolhasSecoes: escolhasSecoes,
        capaPreview: null, urlsRevogar: [] };
      renderConfirmarImportacao($("#conteudo"));
    } catch (e) {
      importacao = null;
      // Erro específico chega à tela (DRM, PDF escaneado, senha etc.).
      avisar(e && e.message ? e.message
        : "Não consegui ler esse arquivo. Confira se é um EPUB/PDF/TXT/MD/HTML válido e tente de novo.", "warning");
      toast("Falha ao importar o arquivo.");
    }
  }
  /* Revisão de importação das seções fora da história: ouvir tudo
     ou recomendada, com a escolha de cada seção visível/trocável.
     Nada é apagado; seção pulada continua navegável no livro. */
  function escolhaImportacao(i) {
    if (!importacao) return "ouvir";
    if (importacao.modoSecoes === "tudo") return "ouvir";
    return importacao.escolhasSecoes[String(i)] || "ouvir";
  }
  function seloSecaoImportacao(c, i) {
    var secao = c && c.secao;
    if (!secao) return "";
    if (secao.protegido) {
      return secao.categoria === "historia" ? ""
        : '<span class="selo-secao">' + icone("info") +
          esc(secao.rotulo + " · sempre reproduzido") + "</span>";
    }
    if (secao.confianca < 60) return "";
    var pula = escolhaImportacao(i) === "pular";
    return '<span class="selo-secao' + (pula ? " pulada" : "") + '">' +
      icone(pula ? "skip_next" : "info") +
      esc(secao.rotulo + " · " + secao.confianca + "% de confiança · " +
        (pula ? "será pulado na leitura"
          : secao.acao === "perguntar" ? "confira: por padrão, será ouvido"
          : "será ouvido")) + "</span>";
  }
  function htmlRevisaoSecoes() {
    var p = importacao.parsed;
    var relevantes = (p.capitulos || []).map(function (c, i) {
      return { c: c, i: i };
    }).filter(function (x) {
      return x.c.secao && !x.c.secao.protegido && x.c.secao.confianca >= 60;
    });
    if (!relevantes.length) {
      return '<p class="sub">Nenhuma seção fora da história identificada ' +
        "(créditos, sumário, prefácio…): a narração ouve tudo, na ordem.</p>";
    }
    var puladas = relevantes.filter(function (x) {
      return escolhaImportacao(x.i) === "pular";
    }).length;
    var modo = importacao.modoSecoes;
    return '<p class="sub"><b>Seções fora da história:</b> identifiquei ' +
      relevantes.length + (relevantes.length === 1 ? " seção" : " seções") +
      " (créditos, sumário, dedicatória, prefácio, notas, apêndice…). " +
      (modo === "tudo"
        ? "Você escolheu ouvir tudo."
        : puladas + (puladas === 1 ? " será pulada" : " serão puladas") +
          " na leitura recomendada, sempre com aviso e com “ouvir mesmo assim”.") +
      " Nada é apagado e prólogo/epílogo sempre reproduzem. " +
      "Confira cada uma na lista abaixo.</p>" +
      '<div class="acoes-linha secoes-modo" role="group" ' +
      'aria-label="Como tratar as seções fora da história">' +
      '<button type="button" class="btn ' +
      (modo === "recomendada" ? "btn-primario" : "btn-tonal") +
      '" data-imp-modo="recomendada" aria-pressed="' +
      (modo === "recomendada") + '">Recomendada</button>' +
      '<button type="button" class="btn ' +
      (modo === "tudo" ? "btn-primario" : "btn-tonal") +
      '" data-imp-modo="tudo" aria-pressed="' +
      (modo === "tudo") + '">Ouvir tudo</button></div>' +
      '<div class="revisao-secoes">' + relevantes.map(function (x) {
        var pula = escolhaImportacao(x.i) === "pular";
        return '<div class="revisao-secao"><span class="info"><b>' +
          esc(x.c.titulo || "Capítulo " + (x.i + 1)) + "</b>" +
          seloSecaoImportacao(x.c, x.i) +
          (x.c.secao.motivos && x.c.secao.motivos.length
            ? '<span class="motivos">' +
              esc(x.c.secao.motivos.join("; ")) + "</span>" : "") +
          '</span><button type="button" class="btn ' +
          (pula ? "btn-tonal" : "btn-texto") +
          '" data-imp-secao="' + x.i + '" aria-pressed="' + pula + '">' +
          (pula ? icone("skip_next") + " Pular na leitura"
                : icone("play_arrow") + " Ouvir") + "</button></div>";
      }).join("") + "</div>";
  }
  function ligarRevisaoSecoes(main) {
    // Re-renderizar a revisão não pode apagar o que a pessoa já
    // editou nos campos de capa/dados.
    function renderPreservando() {
      var valores = {};
      ["imp-titulo", "imp-autor", "imp-serie", "imp-numero", "imp-editora",
       "imp-ano", "imp-isbn", "imp-status", "imp-colecao", "imp-sinopse"]
        .forEach(function (id) {
          var el = $("#" + id, main);
          if (el) valores[id] = el.value;
        });
      renderConfirmarImportacao(main);
      Object.keys(valores).forEach(function (id) {
        var el = $("#" + id, main);
        if (el) el.value = valores[id];
      });
    }
    $$("[data-imp-modo]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        importacao.modoSecoes = b.dataset.impModo;
        if (importacao.modoSecoes === "recomendada") {
          // Volta aos padrões recomendados (>=85 pula, 60–84 ouve).
          (importacao.parsed.capitulos || []).forEach(function (c, i) {
            if (c.secao && !c.secao.protegido && c.secao.confianca >= 60 && Secoes) {
              importacao.escolhasSecoes[String(i)] =
                Secoes.escolhaPadraoRecomendada(c.secao);
            }
          });
        }
        renderPreservando();
      });
    });
    $$("[data-imp-secao]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        var i = b.dataset.impSecao;
        importacao.modoSecoes = "recomendada";
        importacao.escolhasSecoes[i] =
          escolhaImportacao(Number(i)) === "pular" ? "ouvir" : "pular";
        renderPreservando();
      });
    });
  }
  function renderConfirmarImportacao(main) {
    var p = importacao.parsed, cands = importacao.candidatos || [];
    var totalFrases = (p.capitulos || []).reduce(function (s, c) { return s + ((c.frases || []).length); }, 0);
    main.innerHTML =
      '<div class="cabecalho-pagina"><h1>Confirmar capa e dados</h1>' +
      "<p>Confira os dados antes de salvar. Nada entra na biblioteca sem a sua confirmação.</p></div>" +
      (p.avisos && p.avisos.length
        ? p.avisos.map(function (a) { return '<p class="aviso">' + icone("warning") + esc(a) + "</p>"; }).join("")
        : "") +
      '<section class="cartao"><h2>' + icone("auto_stories") + " Escolha a capa e os dados</h2>" +
      (cands.length
        ? '<div class="candidatos" role="radiogroup" aria-label="Resultados encontrados">' +
          cands.map(function (c, i) {
            // Sem hotlink: a capa do candidato só é baixada (protegida,
            // virando blob local) depois que você seleciona o resultado.
            return '<button type="button" class="candidato" role="radio" aria-checked="' +
              (importacao.escolhido === i) + '" data-candidato="' + i + '">' +
              '<span class="check">' + icone("check") + "</span>" +
              capaHtml({ titulo: c.titulo }) +
              "<b>" + esc(c.titulo || "Sem título") + "</b><span>" + esc(c.autor || "") +
              (c.ano ? " · " + esc(c.ano) : "") + (c.editora ? " · " + esc(c.editora) : "") + "</span></button>";
          }).join("") + "</div>" +
          '<p class="sub">Toque num resultado para preencher os campos abaixo e ver a capa ' +
          '(baixada na hora e guardada no aparelho ao salvar; o livro não guarda link remoto) — ou edite tudo na mão.</p>' +
          '<div id="imp-capa-preview" class="capa-preview"></div>'
        : '<p class="sub">Não achei resultados nas bases de livros. Confira e complete os dados do arquivo abaixo.</p>') +
      '<div class="grade-campos">' +
      campoTexto("imp-titulo", "Título", p.titulo) + campoTexto("imp-autor", "Autor", p.autor) +
      campoTexto("imp-serie", "Série", p.serie) + campoTexto("imp-numero", "Nº na série", p.numeroSerie) +
      campoTexto("imp-editora", "Editora", p.editora) + campoTexto("imp-ano", "Ano", p.ano) +
      campoTexto("imp-isbn", "ISBN", p.isbn) +
      '<label class="campo">Status inicial<select id="imp-status">' +
      '<option value="quero-ouvir">Quero ouvir</option><option value="ouvindo">Ouvindo</option></select></label>' +
      campoTexto("imp-colecao", "Coleção (opcional)", "") + "</div>" +
      '<label class="campo" style="margin-top:14px">Sinopse<textarea id="imp-sinopse" rows="4">' +
      esc(p.sinopse || "") + "</textarea></label></section>" +

      '<section class="cartao"><h2>' + icone("playlist_play") + " Prévia dos capítulos</h2>" +
      '<p class="sub">' + (p.capitulos || []).length + ((p.capitulos || []).length === 1 ? " capítulo" : " capítulos") + " · " + totalFrases + (totalFrases === 1 ? " frase" : " frases") + " · ≈ " +
      fmtDuracao(totalFrases * 0.07) + " de narração.</p>" +
      '<div id="imp-secoes">' + htmlRevisaoSecoes() + "</div>" +
      '<div class="previa-capitulos">' + (p.capitulos || []).map(function (c, i) {
        return '<div class="capitulo-item"><span class="num">' + (i + 1) + '</span><span class="info"><b>' +
          esc(c.titulo || "Capítulo " + (i + 1)) + "</b><span>" + ((c.frases || []).length) + (((c.frases || []).length) === 1 ? " frase" : " frases") + "</span>" +
          seloSecaoImportacao(c, i) + "</span></div>";
      }).join("") + "</div>" +
      '<div class="acoes-linha" style="margin-top:18px; justify-content:flex-end">' +
      '<button type="button" class="btn btn-texto" id="imp-cancelar">Cancelar</button>' +
      '<button type="button" class="btn btn-primario btn-grande" id="imp-confirmar">' +
      icone("check") + " Confirmar e salvar</button></div></section>";

    $$("[data-candidato]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        var i = Number(b.dataset.candidato), c = cands[i];
        importacao.escolhido = i;
        $$("[data-candidato]", main).forEach(function (x) {
          x.setAttribute("aria-checked", String(x === b));
        });
        if (c.titulo) $("#imp-titulo").value = c.titulo;
        if (c.autor) $("#imp-autor").value = c.autor;
        if (c.serie) $("#imp-serie").value = c.serie;
        if (c.numeroSerie) $("#imp-numero").value = c.numeroSerie;
        if (c.editora) $("#imp-editora").value = c.editora;
        if (c.ano) $("#imp-ano").value = c.ano;
        if (c.isbn) $("#imp-isbn").value = c.isbn;
        if (c.sinopse) $("#imp-sinopse").value = c.sinopse;
        mostrarPreviaCapaCandidato(c);
      });
    });
    ligarRadiogroupSetas($(".candidatos", main));
    ligarRevisaoSecoes(main);
    $("#imp-cancelar").addEventListener("click", function () {
      limparImportacao(); navegar("biblioteca");
    });
    $("#imp-confirmar").addEventListener("click", salvarImportacao);
  }
  function limparImportacao() {
    if (importacao && importacao.urlsRevogar) {
      importacao.urlsRevogar.forEach(function (u) {
        try { URL.revokeObjectURL(u); } catch (e) {}
      });
    }
    importacao = null;
  }
  /* Prévia da capa só após selecionar: baixa via downloadCover
     (host conhecido, tipo/tamanho/magic bytes) e mostra o blob local.
     Falhou ou host fora da lista: capa do arquivo/placeholder, nunca
     a URL remota. */
  async function mostrarPreviaCapaCandidato(c) {
    var alvo = $("#imp-capa-preview");
    if (!alvo || !importacao) return;
    var fonte = c && (c.capaUrl || c.capa || c.thumbnail || "");
    importacao.capaPreview = null;
    if (!fonte) {
      alvo.innerHTML = '<p class="sub">Este resultado não traz capa; fica a capa do arquivo (se houver).</p>';
      return;
    }
    if (!podeBuscarMetadados()) {
      alvo.innerHTML = '<p class="sub">Capa não baixada agora (ajuste \u201csó no Wi-Fi\u201d); ' +
        'fica a capa do arquivo ou a capa padrão.</p>';
      return;
    }
    alvo.innerHTML = '<p class="sub">Baixando a capa para você conferir\u2026</p>';
    var blob = null;
    try { blob = Metadata && Metadata.downloadCover ? await Metadata.downloadCover(fonte) : null; }
    catch (e) { blob = null; }
    if (!importacao || !$("#imp-capa-preview")) return;
    if (!blob) {
      alvo.innerHTML = '<p class="sub">A capa deste resultado não baixou; fica a capa do arquivo ' +
        'ou a capa padrão.</p>';
      return;
    }
    var url = URL.createObjectURL(blob);
    importacao.urlsRevogar.push(url);
    importacao.capaPreview = { fonte: fonte, blob: blob };
    alvo.innerHTML = '<span class="capa capa-preview-img"><img src="' + esc(url) +
      '" alt="Capa do resultado escolhido"></span>' +
      '<p class="sub">Capa baixada e guardada no aparelho ao salvar.</p>';
  }
  async function salvarImportacao() {
    var p = importacao.parsed;
    var btn = $("#imp-confirmar");
    btn.disabled = true; btn.textContent = "Salvando…";
    try {
      var capaBlob = p.capaBlob || null;
      var escolhido = importacao.candidatos[importacao.escolhido];
      var capaUrlCand = escolhido && (escolhido.capaUrl || escolhido.capa || escolhido.thumbnail);
      if (importacao.capaPreview && importacao.capaPreview.fonte === capaUrlCand) {
        capaBlob = importacao.capaPreview.blob;
      } else if (capaUrlCand && Metadata && Metadata.downloadCover && podeBuscarMetadados()) {
        try { capaBlob = (await Metadata.downloadCover(capaUrlCand)) || capaBlob; }
        catch (e) { /* mantém a do arquivo; nunca salva a URL remota */ }
      }
      var totalFrases = (p.capitulos || []).reduce(function (s, c) { return s + ((c.frases || []).length); }, 0);
      var livro = {
        titulo: $("#imp-titulo").value.trim() || p.titulo || "Sem título",
        autor: $("#imp-autor").value.trim(),
        isbn: $("#imp-isbn").value.trim(),
        sinopse: $("#imp-sinopse").value.trim(),
        serie: $("#imp-serie").value.trim(),
        numeroSerie: $("#imp-numero").value.trim(),
        editora: $("#imp-editora").value.trim(),
        ano: $("#imp-ano").value.trim(),
        paginas: p.paginas || null,
        formato: p.formato || "",
        capaBlob: capaBlob,
        capaUrl: null, // sem hotlink: capa é blob local ou placeholder
        status: statusParaSalvar($("#imp-status").value),
        colecao: $("#imp-colecao").value.trim(),
        velocidade: Number(settings.velocidadePadrao) || 1,
        totalCapitulos: (p.capitulos || []).length,
        totalFrases: totalFrases,
        duracaoMinutos: Math.round(totalFrases * 0.07),
        duracaoEstimadaMs: Math.round(totalFrases * 4200),
        capituloAtual: 0, fraseAtual: 0,
        modoSecoes: importacao.modoSecoes || "recomendada",
        secoesEscolhas: importacao.modoSecoes === "tudo"
          ? {} : (importacao.escolhasSecoes || {}),
        pontoLeitura: { capitulo: 0, frase: 0, atualizadoEm: Date.now() },
        adicionadoEm: Date.now(), ultimoPlay: null
      };
      await DB.putBook(livro); // preenche livro.id (automático)
      await DB.putChapters(livro.id, p.capitulos || []);
      // Original guardado neste aparelho: é ele que o backup
      // opcional no Drive salva (só o livro, nada além).
      await guardarOriginal(livro.id, importacao.arquivoFile, importacao.sha256);
      limparImportacao();
      await recarregarLivros();
      toast("“" + livro.titulo + "” entrou na biblioteca.");
      aquecerVozEmFundo(livro); // importou: já pré-gera o começo
      navegar("detalhe", livro.id);
    } catch (e) {
      btn.disabled = false; btn.innerHTML = icone("check") + " Confirmar e salvar";
      toast("Não consegui salvar. O armazenamento do navegador pode estar cheio.");
    }
  }

  /* ---------------- vozes ---------------- */
  function assinaturaVozes(lista) {
    return (lista || []).map(function (v) {
      return vozId(v) + "|" + (v.disponivel === false ? "0" : "1") +
        "|" + (v.online ? "online" : v.local ? "local" : "-");
    }).join(";");
  }
  async function obterVozes() {
    if (vozesCache) return vozesCache;
    try {
      vozesCache = (Voices && (await (Voices.ready ? Voices.ready() : Voices.list()))) || [];
    }
    catch (e) { vozesCache = []; }
    vozesAssinatura = assinaturaVozes(vozesCache);
    return vozesCache;
  }
  function idiomaVoz(v) {
    var lang = String(v.idioma || v.lang || "");
    if (/^pt[-_]BR$/i.test(lang)) return "Português (Brasil)";
    if (/^pt[-_]PT$/i.test(lang)) return "Português (Portugal)";
    return lang;
  }
  function vozId(v) { return v.id || v.voiceURI || v.nome || v.name || ""; }
  function vozNome(v) { return v.nome || v.name || "Voz do navegador"; }
  function aplicarRitmoAgora() {
    if (Player && Player.aplicarRitmo) Player.aplicarRitmo();
  }
  /* Desligar consentimento com a voz online tocando troca na hora
     para a voz local/Dora, sem esperar a próxima frase. */
  function aplicarConsentimentoVoz(chave) {
    if (!Player || !Player.setVoice) return;
    var atual = String(settings.vozPadrao || "");
    if (chave === "processamentoRapidoOnline" &&
        !settings.processamentoRapidoOnline && /^online:/.test(atual)) {
      definirSetting("vozPadrao", "kokoro:dora");
      Player.setVoice("kokoro:dora");
      toast("Processamento online desligado. A narração voltou para a Dora Clara.");
    } else if (chave === "vozOnlinePermitida" && !settings.vozOnlinePermitida &&
        Player.state && Player.state.tocando) {
      Player.setVoice(atual);
    }
  }
  async function renderVozes(main) {
    main.innerHTML =
      '<div class="cabecalho-pagina"><h1>Vozes</h1><p>' +
      (CatalogoVozes ? CatalogoVozes.CATALOGO.length : 14) + " vozes para ouvir e comparar: " +
      "use o filtro para achar a sua, ouça a amostra de cada uma e favorite as que mais gostar.</p></div>" +
      '<p class="aviso">' + icone("shield") +
      "Por padrão, só voz <b>local</b>: o texto narrado não sai do aparelho. " +
      "Voz <b>online</b> pode enviar o texto ao fornecedor da voz e só funciona se você permitir abaixo.</p>" +
      '<section class="cartao" aria-label="Privacidade da voz">' +
      linhaInterruptor("vozOnlinePermitida", "Permitir voz online",
        "Envia o texto narrado ao fornecedor da voz quando a voz escolhida é online. " +
        "Desligado, só vozes locais do aparelho são usadas.") +
      linhaInterruptor("processamentoRapidoOnline", "Processamento rápido online",
        "Francisca e Antônio Rápidos: o texto da frase é processado no servidor " +
        "(voz neural da Microsoft) e o áudio volta pronto, guardado em cache neste " +
        "aparelho para ouvir depois sem internet — inclusive pré-busca do começo ao " +
        "abrir/importar o livro, para o play sair na hora. Muito mais rápido que gerar no " +
        "aparelho, inclusive no PC. Desligado (padrão), nada sai daqui; se o servidor " +
        "falhar, a narração continua com a voz local baixada.") + "</section>" +
      '<section class="cartao" aria-label="Ritmo e tom da voz"><h2>' + icone("tune") +
      " Ritmo e tom</h2>" +
      linhaSlider("ritmoVoz", "Ritmo da voz", "Velocidade base da fala (vale na amostra e soma com a do player).", 0.5, 1.5, 0.05, "vezes") +
      linhaSlider("tomVoz", "Tom da voz", "Mais grave ou mais agudo (voz do navegador; a neural mantém o tom dela).", 0.5, 1.5, 0.05, "vezes") +
      "</section>" +
      '<section class="cartao" aria-label="Espaço das vozes e áudios"><h2>' +
      icone("storage") + " Espaço neste aparelho</h2>" +
      '<p class="sub" id="espaco-vozes">Conferindo o espaço usado…</p>' +
      '<div class="acoes-linha"><button type="button" class="btn btn-tonal" ' +
      'id="btn-limpar-audio-cache">' + icone("delete") +
      " Apagar áudios pré-gerados</button></div>" +
      '<p class="sub">Apagar os áudios não apaga livros nem vozes baixadas; ' +
      "a narração volta a gerar na hora (ou pré-gere de novo).</p></section>" +
      '<section aria-label="Catálogo de vozes"><h2 style="margin-bottom:12px">Catálogo de vozes</h2>' +
      '<p class="sub">As <b>leves offline</b> narram neste aparelho, sem o texto do livro sair daqui. ' +
      "<b>Dora Clara é a voz padrão</b>: um download só (cerca de 124 MB com o motor, prefira o Wi-Fi) " +
      "libera ela, Alex Narrador, Contador Grave, a mistura Dora + Alex e a Dora Personalizada. " +
      "Cadu, Faber, Jeff Leve e Edresson Direto baixam uma a uma (cerca de 93 MB a primeira). " +
      "Dá para apagar qualquer download quando quiser. " +
      "As <b>expressivas</b> (Sofia, Nicolau, Rafael, <b>Marina</b> e Rafael Expressivo) " +
      "também narram neste aparelho, no mesmo download, e dá para selecionar no player.</p>" +
      '<div class="filtro-vozes">' +
      '<div class="busca-campo">' + icone("search") +
      '<input id="busca-voz" type="search" autocomplete="off" ' +
      'placeholder="Buscar voz pelo nome…" aria-label="Buscar voz pelo nome" value="' +
      esc(settings.filtroVozes.busca) + '"></div>' +
      '<div class="chips-vozes" id="chips-vozes" role="group" aria-label="Filtrar o catálogo de vozes"></div>' +
      '<p class="card-meta catalogo-resumo" id="catalogo-resumo" aria-live="polite"></p></div>' +
      '<div id="lista-catalogo-vozes"><p class="card-meta">' + icone("schedule") + " Conferindo vozes baixadas…</p></div>" +
      '<p class="sub">Créditos e licenças: Cadu e Jeff Leve (dataset CC0) e Edresson Direto, ' +
      'do projeto aberto Piper. Faber: dataset CC0 sobre a base Hi-Fi TTS ' +
      '(gravações da leitora Cori Samuel, NVIDIA), licenciada em ' +
      '<a href="https://creativecommons.org/licenses/by/4.0/deed.pt-br" target="_blank" rel="noopener">CC BY 4.0</a>; ' +
      'a voz é um modelo treinado/adaptado a partir dessa base. Edresson Direto: ' +
      'modelo treinado/adaptado a partir do corpus ' +
      '<a href="https://github.com/Edresson/TTS-Portuguese-Corpus" target="_blank" rel="noopener">TTS-Portuguese-Corpus</a>, ' +
      'licenciado em ' +
      '<a href="https://creativecommons.org/licenses/by/4.0/deed.pt-br" target="_blank" rel="noopener">CC BY 4.0</a>. ' +
      "Motor ONNX Runtime (MIT); fonemizador eSpeak NG (GPL-3.0). " +
      "Dora Clara, Alex Narrador, Contador Grave e a mistura Dora + Alex são vozes do projeto aberto " +
      "Kokoro (Apache-2.0); a Dora Personalizada é uma variação a partir da Dora. " +
      "Sofia Expressiva, Nicolau Calmo e Rafael Cinematográfico são vozes criadas com " +
      "Qwen3-TTS VoiceDesign (Apache-2.0). Marina Expressiva e Rafael Expressivo são vozes criadas " +
      "por descrição com VoxCPM2 (Apache-2.0). Todas são vozes sintéticas: nenhuma é clone de ninguém.</p></section>" +
      (catalogoDisponivel()
        ? '<p class="sub">As vozes do navegador (Google/Microsoft) ficam só como reserva, ' +
          "se o catálogo falhar neste aparelho — por isso não aparecem na seleção.</p>"
        : '<section aria-label="Voz leve do navegador"><h2 style="margin-bottom:12px">Voz leve (neste aparelho)</h2>' +
          '<div id="lista-vozes"><p class="card-meta">' + icone("schedule") + " Procurando vozes do navegador…</p></div></section>") +
      '<section style="margin-top:26px" aria-label="Recursos futuros"><h2 style="margin-bottom:12px">Em breve</h2>' +
      '<div class="voz-item" aria-disabled="true"><span class="voz-icone">' + icone("record_voice_over") + "</span>" +
      '<span class="info"><b>Voz criada</b><span class="voz-perfil">Recurso futuro: uma voz personalizada para narrar seus livros. ' +
      "Enquanto isso, o catálogo acima já tem vozes para todo gosto.</span></span>" +
      '<span class="voz-acoes"><span class="selo-futuro">Em breve</span></span></div>' +
      '<div class="voz-item" aria-disabled="true"><span class="voz-icone">' + icone("mic") + "</span>" +
      '<span class="info"><b>Minha voz</b><span class="voz-perfil">Recurso futuro: narrar com a sua própria voz, ' +
      "gravada e autorizada por você.</span></span>" +
      '<span class="voz-acoes"><span class="selo-futuro">Em breve</span></span></div>' +
      '<p class="aviso">' + icone("shield") +
      "Sua voz só é gravada e usada com a sua autorização.</p></section>";
    $$("[data-setting-switch]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        var chave = b.dataset.settingSwitch;
        definirSetting(chave, !settings[chave]);
        vozesCache = null;
        aplicarConsentimentoVoz(chave);
        renderVozes(main);
        var novoInterruptor = $('[data-setting-switch="' + chave + '"]', main);
        if (novoInterruptor) novoInterruptor.focus();
      });
    });
    $$("[data-setting-slider]", main).forEach(function (r) {
      r.addEventListener("input", function () {
        var chave = r.dataset.settingSlider, valor = Number(r.value);
        var rotulo = $('[data-valor-de="' + chave + '"]', main);
        if (rotulo) rotulo.textContent = formatarValor(valor, r.dataset.formato);
        definirSetting(chave, valor);
      });
      r.addEventListener("change", function () {
        if (r.dataset.settingSlider === "ritmoVoz" ||
            r.dataset.settingSlider === "tomVoz") aplicarRitmoAgora();
      });
    });
    ligarFiltroVozes(main);
    (async function () {
      var alvoEspaco = $("#espaco-vozes", main);
      var btnLimpar = $("#btn-limpar-audio-cache", main);
      async function mostrarEspaco() {
        if (!alvoEspaco || !alvoEspaco.isConnected) return;
        var partes = [];
        if (Player && Player.espacoAudioCache) {
          var audio = await Player.espacoAudioCache();
          partes.push("Áudios pré-gerados: " + audio.itens +
            (audio.itens === 1 ? " trecho, " : " trechos, ") +
            fmtMB(audio.bytes) + ".");
        }
        if (navigator.storage && navigator.storage.estimate) {
          try {
            var est = await navigator.storage.estimate();
            if (est && est.usage != null) {
              partes.push("Total do Audiolivros neste aparelho: " +
                fmtMB(est.usage) +
                (est.quota ? " de " + fmtMB(est.quota) + " disponíveis" : "") + ".");
            }
          } catch (e) {}
        }
        if (alvoEspaco.isConnected) {
          alvoEspaco.textContent = partes.join(" ") ||
            "Este navegador não conta o espaço usado.";
        }
      }
      mostrarEspaco();
      if (btnLimpar) btnLimpar.addEventListener("click", async function () {
        var escolhaLimpar = await dialogoEscolha(
          "<h2>Apagar os áudios pré-gerados?</h2>" +
          "<p>Todos os áudios pré-gerados deste aparelho serão apagados. " +
          "Livros e vozes baixadas ficam.</p>" +
          '<div class="acoes"><button type="button" class="btn btn-texto" id="limpar-audio-nao">Cancelar</button>' +
          '<button type="button" class="btn btn-perigo" id="limpar-audio-sim">' +
          icone("delete") + " Apagar áudios</button></div>",
          [["#limpar-audio-sim", "sim"], ["#limpar-audio-nao", "nao"]]);
        if (escolhaLimpar !== "sim") return;
        var limpou = Player && Player.limparAudioCache
          ? await Player.limparAudioCache() : false;
        toast(limpou ? "Áudios pré-gerados apagados."
          : "Não consegui apagar todos os áudios agora. Tente de novo.");
        mostrarEspaco();
      });
    })();
    carregarAmostrasNovas().catch(function () { /* clique tenta de novo e avisa */ });
    carregarAmostrasPiper().catch(function () { /* idem */ });
    renderCatalogoVozes(main);
    var vozes = await obterVozes();
    if (vista !== "vozes") return;
    var alvo = $("#lista-vozes");
    if (!alvo) return; // catálogo disponível: navegador é só reserva
    if (!vozes.length) {
      alvo.innerHTML = '<div class="vazio">' + icone("volume_up") + "<h2>Nenhuma voz encontrada</h2>" +
        "<p>Este navegador não ofereceu vozes de narração. Tente o Chrome/Edge ou instale uma voz em português no aparelho.</p></div>";
      return;
    }
    var disponiveis = vozes.filter(function (v) { return v.tipo !== "futura" && v.tipo !== "neural"; });
    var reais = disponiveis.filter(function (v) { return vozId(v) !== "navegador-padrao"; });
    var atual = String(settings.vozPadrao || "");
    if (!reais.length) {
      // Sem voz em português de verdade: mensagem honesta, sem
      // fingir uma "voz padrão" testável que não existe.
      alvo.innerHTML = '<div class="vazio">' + icone("volume_up") + "<h2>Nenhuma voz em português</h2>" +
        "<p>Este navegador não ofereceu nenhuma voz pt-BR para testar. Instale uma voz em " +
        "português no aparelho (nas configurações de acessibilidade/texto para fala) ou " +
        "tente o Chrome/Edge. Se uma voz aparecer, esta lista se atualiza sozinha.</p></div>";
      return;
    }
    var qtdBr = reais.filter(function (v) { return /^pt[-_]BR$/i.test(v.idioma || ""); }).length;
    var nenhumaUtilizavel = disponiveis.every(function (v) { return v.disponivel === false; });
    alvo.innerHTML =
      '<p class="card-meta">' + reais.length +
      (reais.length === 1 ? " voz em português" : " vozes em português") +
      " neste navegador" + (qtdBr ? " (" + qtdBr + " pt-BR, primeiro na lista)" : "") + ".</p>" +
      (!qtdBr
        ? '<p class="aviso">' + icone("warning") +
          "Nenhuma voz pt-BR aqui: as vozes abaixo são de português de outro país " +
          "e podem soar diferentes do que você espera.</p>"
        : "") +
      (nenhumaUtilizavel
        ? '<p class="aviso">' + icone("warning") +
          "Nenhuma voz utilizável agora: instale uma voz pt-BR local do aparelho " +
          "ou ative \u201cPermitir voz online\u201d acima, sabendo que o texto narrado " +
          "pode ir ao fornecedor da voz.</p>"
        : "") +
      disponiveis.map(function (v) {
      var id = vozId(v);
      // Rótulo fiel à voz que seria usada: online só se online, local
      // só se local; sem voz utilizável, nenhum dos dois (nunca um
      // selo "Local" mentindo para a voz padrão/indisponível).
      var rotuloLocal = v.online ? "Online" : v.local ? "Local" : "Indisponível";
      var detalhe = [rotuloLocal, idiomaVoz(v), v.genero || "",
        v.padrao && vozId(v) !== "navegador-padrao" ? "Padrão do aparelho" : "",
        v.motivo || ""].filter(Boolean).join(" · ");
      var ativa = atual === String(id) && v.disponivel !== false;
      return '<div class="voz-item' + (ativa ? " voz-ativa" : "") +
        '" data-voz="' + esc(id) + '"><span class="voz-icone">' + icone("graphic_eq") + "</span>" +
        '<span class="info"><b>' + esc(vozNome(v)) + '</b><span class="selos-voz">' +
        '<span class="selo-voz">' + rotuloLocal + "</span>" +
        (ativa ? '<span class="selo-voz selo-uso">Ativa</span>' : "") + "</span>" +
        '<span class="voz-perfil">' + esc(detalhe || "Voz do navegador") + "</span></span>" +
        '<span class="voz-acoes">' +
        '<button type="button" class="btn btn-tonal" data-testar-voz="' + esc(id) + '" aria-label="Ouvir amostra de ' +
        esc(vozNome(v)) + '">' + icone("play_arrow") + " Ouvir amostra</button>" +
        '<span class="voz-ativa-linha"><span>' + (ativa ? "Voz ativa" : "Usar esta voz") + "</span>" +
        '<button type="button" class="interruptor" role="switch" aria-checked="' + ativa +
        '" aria-label="Usar a voz ' + esc(vozNome(v)) + ' na narração" data-ativar-voz="' + esc(id) + '"' +
        (v.disponivel === false ? " disabled" : "") + "></button></span></span></div>";
    }).join("");
    $$("[data-voz]", alvo).forEach(function (item) {
      function escolher() {
        var v = disponiveis.filter(function (x) { return String(vozId(x)) === item.dataset.voz; })[0];
        if (v && v.disponivel === false) {
          toast(v.online
            ? "Voz online desligada. Ative \u201cPermitir voz online\u201d só se concordar em enviar o texto narrado ao fornecedor."
            : "Essa voz não está utilizável neste aparelho.");
          return;
        }
        if (String(settings.vozPadrao || "") === item.dataset.voz &&
            item.dataset.voz !== "navegador-padrao") {
          definirSetting("vozPadrao", "kokoro:dora");
          toast("Voz desativada. A narração volta para a Dora Clara, a padrão.");
        } else {
          definirSetting("vozPadrao", item.dataset.voz);
          toast("Voz ativa para a narração.");
        }
        var livroNav = livroTocando();
        if (livroNav) { livroNav.vozId = settings.vozPadrao; DB.putBook(livroNav).catch(function () {}); }
        if (Player && Player.setVoice) Player.setVoice(settings.vozPadrao);
        renderVozes(main);
      }
      item.addEventListener("click", function (e) {
        if (e.target.closest("[data-testar-voz]")) return;
        escolher();
      });
      /* Sem role=radio no card: o interruptor dentro dele é o
         controle (radio com botão dentro confunde leitor de tela). */
    });
    $$("[data-testar-voz]", alvo).forEach(function (b) {
      b.addEventListener("click", function () {
        var estavaTocando = Player && Player.state && Player.state.tocando;
        pararAmostras(); // amostra do catálogo não toca junto com esta
        var ok = Voices && Voices.preview
          ? Voices.preview(b.dataset.testarVoz, function (msg) { toast(msg); })
          : false;
        if (!ok) toast("Amostra indisponível: voz online sem permissão ou voz que sumiu do navegador.");
        else if (ok === "parada") toast("Amostra parada.");
        else if (estavaTocando) toast("Narração pausada para você ouvir a amostra.");
      });
    });
  }


  /* -------- catálogo completo de vozes (14) com filtro --------
     Piper e Kokoro baixam e narram no aparelho, inclusive as
     expressivas (perfis do motor leve). Filtro puro em
     js/catalogo-vozes.js; busca e chips combinam e ficam salvos. */
  var amostraNeuralAudio = null, amostraNeuralBtn = null;
  function pararAmostras() {
    amostraPedido++; // cancela amostra sob demanda ainda carregando
    if (amostraNeuralAudio) { amostraNeuralAudio.pause(); amostraNeuralAudio = null; }
    if (amostraNeuralBtn && amostraNeuralBtn.isConnected) {
      amostraNeuralBtn.innerHTML = amostraNeuralBtn._rotuloOriginal ||
        (icone("play_arrow") + " Ouvir amostra");
      if (amostraNeuralBtn._ariaOriginal)
        amostraNeuralBtn.setAttribute("aria-label", amostraNeuralBtn._ariaOriginal);
    }
    amostraNeuralBtn = null;
    if (amostraPreviaAudio) { amostraPreviaAudio.pause(); amostraPreviaAudio = null; }
    if (amostraPreviaBtn && amostraPreviaBtn.isConnected) {
      amostraPreviaBtn.innerHTML = amostraPreviaBtn._rotuloOriginal ||
        (icone("play_arrow") + " Ouvir amostra");
      if (amostraPreviaBtn._ariaOriginal)
        amostraPreviaBtn.setAttribute("aria-label", amostraPreviaBtn._ariaOriginal);
    }
    amostraPreviaBtn = null;
  }
  /* Catálogo narra neste aparelho? Se sim, as vozes do navegador
     (Google/Microsoft) nem aparecem na seleção: são só fallback
     para quando o catálogo não roda aqui. */
  function catalogoDisponivel() {
    return !!(KokoroVoices && KokoroVoices.suportado()) ||
      !!(PiperVoices && typeof Worker !== "undefined" &&
        navigator.storage && navigator.storage.getDirectory);
  }
  function kokoroInfo(id) {
    return (catalogoKokoro || []).filter(function (v) { return v.id === id; })[0] ||
      (KokoroVoices ? KokoroVoices.list().filter(function (v) {
        return v.id === id;
      })[0] : null);
  }
  function estadoFiltroVozes() {
    return {
      busca: settings.filtroVozes.busca,
      filtros: settings.filtroVozes.filtros,
      favoritas: settings.vozesFavoritas,
      baixadas: (catalogoPiper || []).concat(catalogoKokoro || [])
        .filter(function (v) { return v.baixada; })
        .map(function (v) { return v.id; })
    };
  }
  function salvarFiltroVozes() { salvarSettings(); }
  function ligarFiltroVozes(main) {
    var busca = $("#busca-voz", main);
    if (busca) busca.addEventListener("input", function () {
      settings.filtroVozes.busca = busca.value;
      salvarFiltroVozes();
      atualizarCatalogo(main); // não toca no campo: foco e texto ficam
    });
    var chips = $("#chips-vozes", main);
    if (chips) chips.addEventListener("click", function (e) {
      var b = e.target.closest("[data-filtro-voz]");
      if (!b) return;
      var id = b.dataset.filtroVoz, atuais = settings.filtroVozes.filtros;
      if (id === "todas") settings.filtroVozes.filtros = [];
      else if (atuais.indexOf(id) >= 0)
        settings.filtroVozes.filtros = atuais.filter(function (c) { return c !== id; });
      else {
        // Genero e tipo sao dimensoes exclusivas: femininas+masculinas
        // (ou leves+expressivas) nunca casa com voz nenhuma.
        var irmaos = { femininas: "masculinas", masculinas: "femininas",
          leves: "expressivas", expressivas: "leves" };
        settings.filtroVozes.filtros = atuais
          .filter(function (c) { return c !== irmaos[id]; }).concat(id);
      }
      salvarFiltroVozes();
      atualizarCatalogo(main);
      var novoChip = $('[data-filtro-voz="' + id + '"]', main);
      if (novoChip) novoChip.focus();
    });
  }
  async function renderCatalogoVozes(main) {
    if (!CatalogoVozes) {
      var alvo = $("#lista-catalogo-vozes", main);
      if (alvo) alvo.innerHTML = '<p class="aviso">' + icone("warning") +
        "O catálogo de vozes não carregou neste navegador.</p>";
      return;
    }
    if (PiperVoices) {
      catalogoPiper = await PiperVoices.refresh()
        .catch(function () { return PiperVoices.list(); });
    } else catalogoPiper = [];
    if (KokoroVoices) {
      catalogoKokoro = await KokoroVoices.refresh()
        .catch(function () { return KokoroVoices.list(); });
    } else catalogoKokoro = [];
    if (vista !== "vozes" || !$("#lista-catalogo-vozes", main)) return;
    atualizarCatalogo(main);
  }
  function seloVoz(texto, cls) {
    return '<span class="selo-voz ' + (cls || "") + '">' + esc(texto) + "</span>";
  }
  function cardVozCatalogo(voz) {
    var piper = (catalogoPiper || []).filter(function (v) { return v.id === voz.id; })[0];
    var favorita = settings.vozesFavoritas.indexOf(voz.id) >= 0;
    var emUso = String(settings.vozPadrao || "") === voz.id;
    var genero = voz.genero === "feminina" ? "Feminina"
      : voz.genero === "masculina" ? "Masculina" : "Mista";
    var selos = seloVoz(genero) +
      seloVoz(voz.tipo === "leve" ? "Leve offline" : "Expressiva",
        voz.tipo === "leve" ? "selo-leve" : "selo-expressiva") +
      (voz.id === "kokoro:dora" ? seloVoz("Padrão", "selo-uso") : "") +
      (voz.motor === "kokoro" && kokoroInfo(voz.id) && kokoroInfo(voz.id).baixada
        ? seloVoz("Baixada") : "") +
      (voz.tipo === "expressiva" ? seloVoz("Narra no aparelho") : "") +
      (piper && piper.baixada ? seloVoz("Baixada") : "") +
      (Player && Player.state && Player.state.vozEfetivaId === voz.id &&
       Player.state.vozEscolhidaId && Player.state.vozEscolhidaId !== voz.id &&
       Player.state.bookId != null
        ? seloVoz("Tocando agora", "selo-uso") : "") +
      (emUso ? seloVoz(
        (voz.motor === "piper" && piper && piper.baixada) ||
        (voz.motor === "kokoro" && kokoroInfo(voz.id) && kokoroInfo(voz.id).baixada)
          ? "Ativa" : "Ativa — falta baixar", "selo-uso") : "");
    var detalhe, acoes = "";
    if (voz.motor === "piper" && piper) {
      detalhe = (piper.baixada
        ? "Baixada neste aparelho (" + piper.tamanhoMB + " MB), narra sem internet"
        : "Download de " + piper.primeiraVezMB + " MB, uma vez só") +
        " · " + piper.licenca;
      acoes = piper.baixada
        ? '<button type="button" class="btn btn-tonal" data-neural-previa="' + esc(voz.id) +
          '" data-amostra-src="' + esc(piper.amostra || voz.amostraChave || "") +
          '" data-aquecer-voz="' + esc(voz.id) + '">' +
          icone("play_arrow") + " Ouvir amostra</button>" +
          '<span class="voz-ativa-linha"><span>' + (emUso ? "Voz ativa" : "Usar esta voz") + "</span>" +
          '<button type="button" class="interruptor" role="switch" aria-checked="' + emUso +
          '" aria-label="Usar a voz ' + esc(voz.nome) + ' na narração" data-neural-usar="' +
          esc(voz.id) + '"></button></span>' +
          '<button type="button" class="btn btn-texto" data-neural-apagar="' + esc(voz.id) + '">' +
          icone("delete") + " Apagar download</button>"
        : '<button type="button" class="btn btn-tonal" data-neural-previa="' + esc(voz.id) +
          '" data-amostra-src="' + esc(piper.amostra || voz.amostraChave || "") + '">' +
          icone("play_arrow") + " Ouvir amostra</button>" +
          '<button type="button" class="btn btn-primario btn-baixar-compacto" data-neural-baixar="' + esc(voz.id) +
          '" aria-label="Baixar a voz ' + esc(voz.nome) + ' (' + piper.primeiraVezMB + ' MB)">' +
          icone("download") + " " + piper.primeiraVezMB + " MB</button>" +
          '<span class="voz-ativa-linha"><span>' +
          (emUso ? "Ativa — falta baixar" : "Usar esta voz") + "</span>" +
          '<button type="button" class="interruptor" role="switch" aria-checked="' + emUso +
          '" aria-label="Usar a voz ' + esc(voz.nome) + ' na narração (seleciona e baixa)" ' +
          'data-neural-selecionar-baixar="' + esc(voz.id) + '"></button></span>';
    } else if (voz.motor === "piper") {
      detalhe = "Voz leve offline que não carregou neste navegador agora.";
      acoes = '<button type="button" class="btn btn-tonal" data-neural-previa="' + esc(voz.id) +
        '" data-amostra-src="' + esc(voz.amostraChave || "") + '">' +
        icone("play_arrow") + " Ouvir amostra</button>";
    } else if (voz.motor === "kokoro") {
      var kokoro = kokoroInfo(voz.id);
      if (kokoro && kokoro.baixada) {
        detalhe = "Baixada neste aparelho, narra sem internet e o texto não sai daqui." +
          (voz.id === "kokoro:dora" ? " É a voz padrão do Audiolivros." : "");
        acoes = '<button type="button" class="btn btn-tonal" data-amostra-nova="' +
          esc(voz.amostra) + '" data-aquecer-voz="' + esc(voz.id) +
          '" aria-label="Ouvir amostra de ' + esc(voz.nome) + '">' +
          icone("play_arrow") + " Ouvir amostra</button>" +
          '<span class="voz-ativa-linha"><span>' + (emUso ? "Voz ativa" : "Usar esta voz") + "</span>" +
          '<button type="button" class="interruptor" role="switch" aria-checked="' + emUso +
          '" aria-label="Usar a voz ' + esc(voz.nome) + ' na narração" data-neural-usar="' +
          esc(voz.id) + '"></button></span>' +
          '<button type="button" class="btn btn-texto" data-kokoro-apagar="' + esc(voz.id) + '">' +
          icone("delete") + " Apagar download</button>";
      } else if (kokoro && kokoro.disponivel) {
        detalhe = (emUso
          ? "Já está selecionada como sua voz — falta baixar para ela narrar. "
          : "") +
          "Um download só (" + kokoro.primeiraVezMB + " MB com o motor, prefira o Wi-Fi) " +
          "libera a Dora, as vozes leves e as expressivas. Depois narra sem internet.";
        acoes = '<button type="button" class="btn btn-tonal" data-amostra-nova="' +
          esc(voz.amostra) + '" aria-label="Ouvir amostra de ' + esc(voz.nome) + '">' +
          icone("play_arrow") + " Ouvir amostra</button>" +
          '<button type="button" class="btn btn-primario btn-baixar-compacto" data-kokoro-baixar="' + esc(voz.id) +
          '" aria-label="Baixar e usar a voz ' + esc(voz.nome) + ' (' + kokoro.primeiraVezMB + ' MB)">' +
          icone("download") + " " + kokoro.primeiraVezMB + " MB</button>" +
          '<span class="voz-ativa-linha"><span>' +
          (emUso ? "Ativa — falta baixar" : "Usar esta voz") + "</span>" +
          '<button type="button" class="interruptor" role="switch" aria-checked="' + emUso +
          '" aria-label="Usar a voz ' + esc(voz.nome) + ' na narração (seleciona e baixa)" ' +
          'data-neural-selecionar-baixar="' + esc(voz.id) + '"></button></span>';
      } else {
        detalhe = "Este navegador não guarda o motor das vozes do catálogo. " +
          "Use o Chrome/Edge atualizados para baixar a Dora.";
        acoes = '<button type="button" class="btn btn-tonal" data-amostra-nova="' +
          esc(voz.amostra) + '" aria-label="Ouvir amostra de ' + esc(voz.nome) + '">' +
          icone("play_arrow") + " Ouvir amostra</button>";
      }
    } else {
      detalhe = "Só prévia: ainda não narra neste aparelho e não entra na seleção do player. " +
        "Para narrar agora, use a Dora ou outra voz leve do catálogo.";
      acoes = '<button type="button" class="btn btn-tonal" data-amostra-nova="' +
        esc(voz.amostra) + '" aria-label="Ouvir amostra de ' + esc(voz.nome) + '">' +
        icone("play_arrow") + " Ouvir amostra</button>";
    }
    (voz.extras || []).forEach(function (extra) {
      acoes += '<button type="button" class="btn btn-contorno btn-extra" data-amostra-nova="' +
        esc(extra.chave) + '" aria-label="Ouvir ' + esc(extra.rotulo) + " de " +
        esc(voz.nome) + '">' + icone("play_arrow") + " " + esc(extra.rotulo) + "</button>";
    });
    {
      acoes += '<button type="button" class="btn btn-texto voz-favorito" data-favoritar-voz="' +
        esc(voz.id) + '" aria-pressed="' + favorita + '" aria-label="' +
        (favorita ? "Desfavoritar " : "Favoritar ") + esc(voz.nome) + '">' +
        icone("star", favorita ? "fill" : "") +
        (favorita ? " Favorita" : " Favoritar") + "</button>";
    }
    return '<div class="voz-item voz-card' + (emUso ? " voz-ativa" : "") + '"' +
      ">" +
      '<span class="voz-icone">' + icone(voz.tipo === "expressiva" ? "graphic_eq" : "record_voice_over") + "</span>" +
      '<span class="info"><b>' + esc(voz.nome) + "</b>" +
      '<span class="selos-voz">' + selos + "</span>" +
      '<span class="voz-perfil">' + esc(voz.perfil) + "</span>" +
      '<span class="voz-detalhe">' + esc(detalhe) + "</span>" +
      (voz.motor === "piper" || voz.motor === "kokoro"
        ? '<span class="voz-status" data-neural-status="' + esc(voz.id) + '"></span>' : "") +
      "</span>" +
      '<span class="voz-acoes">' + acoes + "</span></div>";
  }
  function atualizarCatalogo(main) {
    if (!CatalogoVozes) return;
    var chips = $("#chips-vozes", main), lista = $("#lista-catalogo-vozes", main),
        resumo = $("#catalogo-resumo", main);
    if (!lista) return;
    var estado = estadoFiltroVozes();
    var contagens = CatalogoVozes.contagens(CatalogoVozes.CATALOGO, estado);
    var ativos = settings.filtroVozes.filtros;
    if (chips) chips.innerHTML = CatalogoVozes.FILTROS.map(function (f) {
      var pressionado = f.id === "todas" ? !ativos.length : ativos.indexOf(f.id) >= 0;
      return '<button type="button" class="chip" data-filtro-voz="' + f.id +
        '" aria-pressed="' + pressionado + '">' + esc(f.rotulo) +
        ' <span class="chip-contagem">' + contagens[f.id] + "</span></button>";
    }).join("");
    var visiveis = CatalogoVozes.filtrar(CatalogoVozes.CATALOGO, estado);
    if (resumo) resumo.textContent = visiveis.length === CatalogoVozes.CATALOGO.length
      ? CatalogoVozes.CATALOGO.length + (CatalogoVozes.CATALOGO.length === 1 ? " voz no catálogo" : " vozes no catálogo")
      : "Mostrando " + visiveis.length + " de " + CatalogoVozes.CATALOGO.length +
        (CatalogoVozes.CATALOGO.length === 1 ? " voz" : " vozes");
    if (!visiveis.length) {
      lista.innerHTML = '<div class="vazio">' + icone("search") +
        "<h2>Nenhuma voz com esse filtro</h2>" +
        "<p>Nenhuma voz bate com a busca e os filtros escolhidos. " +
        "Tente outro nome ou limpe o filtro para ver todas as vozes.</p>" +
        '<button type="button" class="btn btn-primario" data-limpar-filtro-vozes>' +
        "Limpar filtro</button></div>";
    } else {
      lista.innerHTML = visiveis.map(cardVozCatalogo).join("");
    }
    var limpar = $("[data-limpar-filtro-vozes]", lista);
    if (limpar) limpar.addEventListener("click", function () {
      settings.filtroVozes = { busca: "", filtros: [] };
      salvarFiltroVozes();
      var campo = $("#busca-voz", main);
      if (campo) campo.value = "";
      atualizarCatalogo(main);
    });
    $$("[data-favoritar-voz]", lista).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.dataset.favoritarVoz, favs = settings.vozesFavoritas;
        var era = favs.indexOf(id) >= 0;
        settings.vozesFavoritas = era
          ? favs.filter(function (x) { return x !== id; }) : favs.concat(id);
        salvarSettings();
        toast(era ? "Removida das favoritas." : "Voz favoritada.");
        atualizarCatalogo(main);
        var novoFav = $('[data-favoritar-voz="' + id + '"]', main);
        if (novoFav) novoFav.focus();
      });
    });
    $$("[data-neural-baixar]", lista).forEach(function (b) {
      b.addEventListener("click", function () {
        confirmarDownloadVoz(main, (catalogoPiper || []).filter(function (v) {
          return v.id === b.dataset.neuralBaixar;
        })[0]);
      });
    });
    $$("[data-neural-usar]", lista).forEach(function (b) {
      b.addEventListener("click", function () {
        if (String(settings.vozPadrao || "") === b.dataset.neuralUsar) {
          if (b.dataset.neuralUsar === "kokoro:dora") {
            toast("A Dora Clara já é a voz padrão.");
            return;
          }
          definirSetting("vozPadrao", "kokoro:dora");
          toast("Voz desativada. A narração volta para a Dora Clara, a padrão.");
        } else {
          definirSetting("vozPadrao", b.dataset.neuralUsar);
          toast("Voz ativa para a narração.");
        }
        var livroAtual = livroTocando();
        if (livroAtual) {
          livroAtual.vozId = settings.vozPadrao;
          DB.putBook(livroAtual).catch(function () {});
        }
        if (Player && Player.setVoice) Player.setVoice(settings.vozPadrao);
        renderVozes(main);
      });
    });
    $$("[data-kokoro-baixar]", lista).forEach(function (b) {
      b.addEventListener("click", function () {
        confirmarDownloadKokoro(main, b.dataset.kokoroBaixar);
      });
    });
    $$("[data-neural-selecionar-baixar]", lista).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.dataset.neuralSelecionarBaixar;
        var voz = CatalogoVozes.CATALOGO.filter(function (v) { return v.id === id; })[0];
        // Seleciona já (padrão + livro atual), mesmo antes do
        // download: a escolha fica visível como "Ativa — falta
        // baixar" e o download é o passo seguinte, não um cadeado.
        definirSetting("vozPadrao", id);
        var l = livroTocando();
        if (l) { l.vozId = id; DB.putBook(l).catch(function () {}); }
        var chip = $("#player-voz-nome");
        if (chip) chip.textContent = "Voz · " + nomeVozAtualPlayer();
        if (Player && Player.setVoice) Player.setVoice(id);
        toast((voz ? voz.nome : "Voz") + " selecionada. Falta baixar para narrar.");
        if (voz && voz.motor === "kokoro") confirmarDownloadKokoro(main, id);
        else confirmarDownloadVoz(main, (catalogoPiper || []).filter(function (v) {
          return v.id === id;
        })[0]);
      });
    });
    $$("[data-kokoro-apagar]", lista).forEach(function (b) {
      b.addEventListener("click", async function () {
        var escolha = await dialogoEscolha(
          '<h2 id="dialogo-titulo">Apagar as vozes baixadas?</h2>' +
          "<p>Isso apaga o pacote compartilhado inteiro (cerca de 124 MB): " +
          "Dora, as outras vozes leves e as expressivas. Dá para baixar de novo depois.</p>" +
          '<div class="acoes"><button type="button" class="btn btn-texto" id="apagar-voz-nao">Cancelar</button>' +
          '<button type="button" class="btn btn-primario" id="apagar-voz-sim">Apagar</button></div>',
          [["#apagar-voz-sim", "sim"], ["#apagar-voz-nao", "nao"]]);
        if (escolha !== "sim") return;
        pararAmostras();
        var apagouKokoro = await KokoroVoices.remove();
        catalogoKokoro = KokoroVoices.list();
        if (Player && Player.setVoice) Player.setVoice(settings.vozPadrao);
        toast(apagouKokoro
          ? "Download das vozes Kokoro apagado deste aparelho. Baixe de novo quando quiser ouvir a Dora."
          : "Não consegui apagar tudo agora. Feche o player e tente de novo.");
        if (vista === "vozes") renderVozes(main);
      });
    });
    $$("[data-neural-apagar]", lista).forEach(function (b) {
      b.addEventListener("click", async function () {
        var escolha = await dialogoEscolha(
          '<h2 id="dialogo-titulo">Apagar esta voz?</h2>' +
          "<p>O download dela sai deste aparelho. Dá para baixar de novo depois.</p>" +
          '<div class="acoes"><button type="button" class="btn btn-texto" id="apagar-voz-nao">Cancelar</button>' +
          '<button type="button" class="btn btn-primario" id="apagar-voz-sim">Apagar</button></div>',
          [["#apagar-voz-sim", "sim"], ["#apagar-voz-nao", "nao"]]);
        if (escolha !== "sim") return;
        pararAmostras();
        var apagouPiper = await PiperVoices.remove(b.dataset.neuralApagar);
        if (String(settings.vozPadrao) === b.dataset.neuralApagar) {
          definirSetting("vozPadrao", "kokoro:dora");
        }
        if (Player && Player.setVoice) Player.setVoice(settings.vozPadrao);
        toast(apagouPiper ? "Voz apagada deste aparelho."
          : "Não consegui apagar esta voz agora. Feche o player e tente de novo.");
        if (vista === "vozes") renderVozes(main);
      });
    });
    $$("[data-neural-amostra]", lista).forEach(function (b) {
      b.addEventListener("click", function () { amostraNeural(main, b); });
    });
    $$("[data-neural-previa]", lista).forEach(function (b) {
      b.addEventListener("click", function () { amostraPrevia(b); });
    });
    $$("[data-amostra-nova]", lista).forEach(function (b) {
      b.addEventListener("click", function () { amostraPrevia(b); });
    });
  }
  var amostraPreviaAudio = null, amostraPreviaBtn = null;
  /* Amostras prontas em base64, TODAS sob demanda: vozes novas
     (Kokoro/expressivas) em js/amostras-novas.js (~1,9 MB) e Piper
     em js/amostras-vozes.js (~292 KB). Nenhuma entra no precache
     nem na abertura do site; o script same-origin versionado só
     carrega no clique da amostra, a CSP (script-src 'self')
     permite, o service worker guarda em cache runtime e o cache
     longo do netlify.toml segura as próximas visitas — offline
     depois da primeira ouvida. Falha de carga não é fingida: o
     clique avisa e pode tentar de novo. */
  var amostrasPromises = {};
  function carregarAmostras(src, globalNome) {
    if (window[globalNome]) return Promise.resolve();
    if (amostrasPromises[src]) return amostrasPromises[src];
    amostrasPromises[src] = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = src;
      script.onload = function () {
        if (window[globalNome]) resolve();
        else {
          amostrasPromises[src] = null;
          reject(new Error("amostras vazias"));
        }
      };
      script.onerror = function () {
        amostrasPromises[src] = null; // próxima tentativa recarrega
        script.remove();
        reject(new Error("amostras não carregaram"));
      };
      document.head.appendChild(script);
    });
    return amostrasPromises[src];
  }
  function carregarAmostrasNovas() {
    return carregarAmostras("js/amostras-novas.js?v=14",
      "AUDIOLIVROS_AMOSTRAS_NOVAS");
  }
  function carregarAmostrasPiper() {
    return carregarAmostras("js/amostras-vozes.js?v=13",
      "AUDIOLIVROS_AMOSTRAS");
  }
  /* Amostra pronta em base64: vozes novas (arquivo sob demanda) ou
     Piper antes do download. Tocar de novo pausa (inclusive durante
     a carga); tocar outra para a anterior e a narração; navegar
     para outra tela cancela até o pedido ainda carregando. */
  var amostraPedido = 0;
  /* Android/Chrome só deixa tocar áudio ligado ao toque. Amostra
     que carrega/sintetiza antes de tocar perdia o gesto e o play
     era recusado em silêncio ("nem inicia a prévia"). Solução: um
     elemento de áudio único, desbloqueado no próprio clique com
     um silêncio curtíssimo; depois ele toca a amostra de verdade. */
  var audioAmostra = null;
  var SILENCIO_WAV = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=";
  function desbloquearAudioAmostra() {
    if (!audioAmostra) audioAmostra = new Audio();
    try {
      audioAmostra.src = SILENCIO_WAV;
      var p = audioAmostra.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* gesto sem áudio: o play real avisa se falhar */ }
    return audioAmostra;
  }
  async function amostraPrevia(btn) {
    if (!btn._rotuloOriginal) {
      btn._rotuloOriginal = btn.innerHTML;
      btn._ariaOriginal = btn.getAttribute("aria-label") || "";
    }
    if (amostraPreviaBtn === btn && btn.isConnected) {
      pararAmostras(); return;
    }
    pararAmostras();
    desbloquearAudioAmostra();
    if (Player && Player.state && Player.state.tocando) Player.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    /* Amostra é o MP3 pronto (instantâneo, como antes); o motor da
       voz baixada aquece em segundo plano, sem segurar o clique —
       sintetizar a amostra ao vivo era a lentidão relatada. */
    if (btn.dataset.aquecerVoz) {
      var motorAquecer = KokoroVoices && KokoroVoices.isKokoro(btn.dataset.aquecerVoz)
        ? KokoroVoices : PiperVoices;
      if (motorAquecer && motorAquecer.ensureVoice)
        motorAquecer.ensureVoice(btn.dataset.aquecerVoz).catch(function () {});
    }
    var pedido = ++amostraPedido;
    amostraPreviaBtn = btn;
    var chaveNova = btn.dataset.amostraNova || "";
    var b64 = "";
    /* Novas e Piper seguem o mesmo caminho sob demanda, com o
       mesmo guarda de pedido (outra amostra/navegação vence). */
    var jaCarregadas = chaveNova
      ? !!window.AUDIOLIVROS_AMOSTRAS_NOVAS
      : !!window.AUDIOLIVROS_AMOSTRAS;
    if (!jaCarregadas)
      btn.innerHTML = icone("schedule") + " Carregando amostra…";
    try {
      await (chaveNova ? carregarAmostrasNovas() : carregarAmostrasPiper());
    } catch (e) {
      if (pedido !== amostraPedido) return;
      amostraPreviaBtn = null;
      if (btn.isConnected) btn.innerHTML = btn._rotuloOriginal;
      toast("Não consegui carregar a amostra agora. Tente de novo.");
      return;
    }
    if (pedido !== amostraPedido) return; // outra amostra/navegação venceu
    b64 = chaveNova
      ? (window.AUDIOLIVROS_AMOSTRAS_NOVAS || {})[chaveNova] || ""
      : (window.AUDIOLIVROS_AMOSTRAS || {})[btn.dataset.amostraSrc] || "";
    if (!b64) {
      amostraPreviaBtn = null;
      if (btn.isConnected) btn.innerHTML = btn._rotuloOriginal;
      toast("A amostra não tocou agora. Tente de novo.");
      return;
    }
    var bytes = Uint8Array.from(atob(b64), function (ch) { return ch.charCodeAt(0); });
    var blobUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/mpeg" }));
    var audio = audioAmostra || new Audio();
    audio.src = blobUrl;
    amostraPreviaAudio = audio;
    btn.innerHTML = icone("pause") + " Pausar amostra";
    btn.setAttribute("aria-label", "Pausar amostra");
    function encerrar() {
      URL.revokeObjectURL(blobUrl);
      if (amostraPreviaAudio === audio) { amostraPreviaAudio = null; amostraPreviaBtn = null; }
      if (btn.isConnected) {
        btn.innerHTML = btn._rotuloOriginal;
        if (btn._ariaOriginal) btn.setAttribute("aria-label", btn._ariaOriginal);
      }
    }
    audio.onended = encerrar;
    audio.onerror = function () {
      encerrar();
      toast("A amostra não tocou agora. Tente de novo.");
    };
    audio.play().catch(function () {
      encerrar();
      toast("A amostra não tocou agora. Tente de novo.");
    });
  }
  function confirmarDownloadVoz(main, v, opcoes) {
    if (!v) return;
    opcoes = opcoes || {};
    abrirDialogo('<h2 id="dialogo-titulo">Baixar a voz ' + esc(v.nome) + "?</h2>" +
      "<p>São <b>" + v.primeiraVezMB + " MB</b> uma única vez" +
      (v.primeiraVezMB > v.tamanhoMB ? " (a voz e o motor que roda no aparelho)" : "") +
      ", guardados neste aparelho. Prefira o Wi-Fi. Depois de baixar, a voz " +
      "funciona sem internet e o texto dos livros não sai daqui.</p>" +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Agora não</button>' +
      '<button type="button" class="btn btn-primario" id="dlg-baixar-voz">' +
      icone("download") + " Baixar " + v.primeiraVezMB + " MB</button></div>");
    if (opcoes.voltar) {
      var cancelar = $("[data-fechar]", $("#dialogo"));
      if (cancelar) cancelar.addEventListener("click", function () {
        dialogoEscVoltar = null;
        setTimeout(opcoes.voltar, 0);
      });
    }
    $("#dlg-baixar-voz").addEventListener("click", async function () {
      fecharDialogo();
      var raiz = main;
      if (opcoes.antesDeBaixar) raiz = await opcoes.antesDeBaixar() || main;
      baixarVozNeural(raiz, v, opcoes);
    });
  }
  async function baixarVozNeural(main, v, opcoes) {
    opcoes = opcoes || {};
    var progressoHtml = '<span class="progresso" role="progressbar" aria-valuemin="0" ' +
      'aria-valuemax="100" aria-label="Baixando voz"><i style="width:0%"></i></span>' +
      '<span class="card-meta" data-neural-progresso-texto>Baixando…</span> ' +
      '<button type="button" class="btn btn-texto" data-neural-cancelar>Cancelar</button>';
    // Reconsulta o status a cada passo: filtrar o catálogo durante o
    // download redesenha o card e o progresso precisa voltar para ele.
    function statusAtual() { return $('[data-neural-status="' + v.id + '"]', main); }
    function mostrar(html) { var st = statusAtual(); if (st) st.innerHTML = html; }
    function mostrarProgresso() {
      var st = statusAtual();
      if (!st || st.querySelector(".progresso")) return st;
      st.innerHTML = progressoHtml;
      var btnCancelar = st.querySelector("[data-neural-cancelar]");
      if (btnCancelar) btnCancelar.addEventListener("click", function () {
        PiperVoices.cancelDownload(v.id);
      });
      return st;
    }
    mostrarProgresso();
    try {
      await PiperVoices.download(v.id, function (recebido, total) {
        var status = mostrarProgresso();
        if (!status) return;
        var pct = total ? Math.min(100, Math.round(recebido / total * 100)) : 0;
        var barra = status.querySelector(".progresso");
        var preenchimento = status.querySelector(".progresso i");
        var texto = status.querySelector("[data-neural-progresso-texto]");
        if (barra) barra.setAttribute("aria-valuenow", String(pct));
        if (preenchimento) preenchimento.style.width = pct + "%";
        if (texto) texto.textContent = "Baixando… " + fmtMB(recebido) +
          " de " + fmtMB(total) + " (" + pct + "%)";
      });
      if (PiperVoices) {
        catalogoPiper = await PiperVoices.refresh()
          .catch(function () { return PiperVoices.list(); });
        vozesCache = null;
      }
      if (window.AudiolivrosPWA) AudiolivrosPWA.persistir();
      if (opcoes.aoBaixar) await opcoes.aoBaixar(v);
      else {
        toast("Voz " + v.nome + " baixada. Ouça a amostra e toque em “Usar esta voz”.");
        if (vista === "vozes") renderVozes(main);
      }
    } catch (e) {
      mostrar("");
      toast(erroAmigavel(e, "Não consegui baixar a voz agora. Confira a internet (prefira o Wi-Fi) e toque em baixar de novo."));
      if (opcoes.aoErro) opcoes.aoErro(e);
    }
  }
  function confirmarDownloadKokoro(main, vozId, opcoes) {
    if (!KokoroVoices) return;
    opcoes = opcoes || {};
    var info = kokoroInfo(vozId) || KokoroVoices.list()[0];
    abrirDialogo('<h2 id="dialogo-titulo">Baixar as vozes do catálogo?</h2>' +
      "<p>São <b>" + info.primeiraVezMB + " MB</b> uma única vez (modelo Kokoro, " +
      "as vozes leves, as expressivas e o motor), guardados neste aparelho. Prefira o Wi-Fi. " +
      "Depois a Dora Clara — a voz padrão — e as outras narram sem internet, " +
      "e o texto dos livros não sai daqui.</p>" +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Agora não</button>' +
      '<button type="button" class="btn btn-primario" id="dlg-baixar-kokoro">' +
      icone("download") + " Baixar " + info.primeiraVezMB + " MB</button></div>");
    if (opcoes.voltar) {
      var cancelar = $("[data-fechar]", $("#dialogo"));
      if (cancelar) cancelar.addEventListener("click", function () {
        dialogoEscVoltar = null;
        setTimeout(opcoes.voltar, 0);
      });
    }
    $("#dlg-baixar-kokoro").addEventListener("click", async function () {
      fecharDialogo();
      var raiz = main;
      if (opcoes.antesDeBaixar) raiz = await opcoes.antesDeBaixar() || main;
      baixarKokoro(raiz, vozId, opcoes);
    });
  }
  async function baixarKokoro(main, vozId, opcoes) {
    opcoes = opcoes || {};
    function statusAtual() {
      return $('[data-neural-status="' + vozId + '"]', main) ||
        $('[data-neural-status="kokoro:dora"]', main);
    }
    function mostrarProgresso() {
      var st = statusAtual();
      if (!st || st.querySelector(".progresso")) return st;
      st.innerHTML = '<span class="progresso" role="progressbar" aria-valuemin="0" ' +
        'aria-valuemax="100" aria-label="Baixando vozes"><i style="width:0%"></i></span>' +
        '<span class="card-meta" data-neural-progresso-texto>Baixando…</span> ' +
        '<button type="button" class="btn btn-texto" data-kokoro-cancelar>Cancelar</button>';
      var btnCancelar = st.querySelector("[data-kokoro-cancelar]");
      if (btnCancelar) btnCancelar.addEventListener("click", function () {
        KokoroVoices.cancelDownload();
      });
      return st;
    }
    mostrarProgresso();
    try {
      await KokoroVoices.download(function (recebido, total) {
        var status = mostrarProgresso();
        if (!status) return;
        var pct = total ? Math.min(100, Math.round(recebido / total * 100)) : 0;
        var barra = status.querySelector(".progresso");
        var preenchimento = status.querySelector(".progresso i");
        var texto = status.querySelector("[data-neural-progresso-texto]");
        if (barra) barra.setAttribute("aria-valuenow", String(pct));
        if (preenchimento) preenchimento.style.width = pct + "%";
        if (texto) texto.textContent = "Baixando… " + fmtMB(recebido) +
          " de " + fmtMB(total) + " (" + pct + "%)";
      });
      catalogoKokoro = await KokoroVoices.refresh()
        .catch(function () { return KokoroVoices.list(); });
      vozesCache = null;
      if (window.AudiolivrosPWA) AudiolivrosPWA.persistir();
      if (opcoes.aoBaixar) await opcoes.aoBaixar();
      else {
        definirSetting("vozPadrao", vozId || "kokoro:dora");
        if (Player && Player.setVoice) Player.setVoice(settings.vozPadrao);
        toast("Vozes baixadas e ativas para narrar.");
        if (vista === "vozes") renderVozes(main);
      }
    } catch (e) {
      var st = statusAtual();
      if (st) st.innerHTML = "";
      toast(erroAmigavel(e, "Não consegui baixar as vozes agora. Confira a internet (prefira o Wi-Fi) e toque em baixar de novo."));
      if (opcoes.aoErro) opcoes.aoErro(e);
    }
  }
  async function amostraNeural(main, btn) {
    var id = btn.dataset.neuralAmostra;
    if (amostraNeuralAudio && amostraNeuralBtn === btn) { pararAmostras(); return; }
    pararAmostras();
    desbloquearAudioAmostra();
    var pedido = ++amostraPedido;
    if (Player && Player.state && Player.state.tocando) Player.pause();
    if (window.speechSynthesis) speechSynthesis.cancel();
    var textoOriginal = btn.innerHTML;
    if (!btn._rotuloOriginal) {
      btn._rotuloOriginal = textoOriginal;
      btn._ariaOriginal = btn.getAttribute("aria-label") || "";
    }
    btn.disabled = true;
    btn.textContent = "Preparando a voz…";
    try {
      var motor = KokoroVoices && KokoroVoices.isKokoro(id) ? KokoroVoices : PiperVoices;
      var blob = await motor.synthesize(id,
        "Olá. Esta é a voz que vai ler os seus livros, direto neste aparelho.",
        Math.min(2, Math.max(0.5, Number(settings.ritmoVoz) || 1)));
      if (pedido !== amostraPedido) {
        btn.disabled = false;
        if (btn.isConnected) btn.innerHTML = textoOriginal;
        return;
      }
      var url = URL.createObjectURL(blob);
      amostraNeuralAudio = audioAmostra || new Audio();
      amostraNeuralAudio.src = url;
      amostraNeuralBtn = btn;
      amostraNeuralAudio.onended = function () {
        URL.revokeObjectURL(url);
        if (amostraNeuralBtn === btn) { amostraNeuralAudio = null; amostraNeuralBtn = null; }
        if (btn.isConnected) {
          btn.innerHTML = textoOriginal;
          if (btn._ariaOriginal) btn.setAttribute("aria-label", btn._ariaOriginal);
        }
      };
      if (Player && Player.state && Player.state.tocando) Player.pause();
      btn.disabled = false;
      btn.innerHTML = icone("pause") + " Parar amostra";
      btn.setAttribute("aria-label", "Parar amostra");
      await amostraNeuralAudio.play();
    } catch (e) {
      if (pedido !== amostraPedido) {
        btn.disabled = false;
        if (btn.isConnected) btn.innerHTML = textoOriginal;
        return;
      }
      if (amostraNeuralAudio) {
        try { amostraNeuralAudio.pause(); } catch (_) {}
        amostraNeuralAudio = null; amostraNeuralBtn = null;
      }
      btn.disabled = false;
      btn.innerHTML = textoOriginal;
      toast(erroAmigavel(e, "A amostra não tocou agora. Tente de novo."));
    }
  }

  /* ---------------- ajustes completos ---------------- */
  function linhaInterruptor(chave, rotulo, descricao) {
    return '<div class="linha-config"><div class="texto"><div class="rotulo">' + rotulo + "</div>" +
      (descricao ? '<div class="descricao">' + descricao + "</div>" : "") + "</div>" +
      '<button type="button" class="interruptor" role="switch" aria-checked="' + !!settings[chave] +
      '" aria-label="' + rotulo + '" data-setting-switch="' + chave + '"></button></div>';
  }
  function linhaSelect(chave, rotulo, descricao, opcoes) {
    var atual = String(settings[chave] == null ? "" : settings[chave]);
    return '<div class="linha-config"><div class="texto"><div class="rotulo">' + rotulo + "</div>" +
      (descricao ? '<div class="descricao">' + descricao + "</div>" : "") + "</div>" +
      '<select class="select-inline" data-setting-select="' + chave + '" aria-label="' + rotulo + '">' +
      opcoes.map(function (o) {
        return '<option value="' + esc(o[0]) + '"' + (atual === String(o[0]) ? " selected" : "") + ">" + esc(o[1]) + "</option>";
      }).join("") + "</select></div>";
  }
  function linhaSlider(chave, rotulo, descricao, min, max, passo, formato) {
    var valor = Number(settings[chave]);
    if (!isFinite(valor)) valor = min;
    return '<div class="linha-config"><div class="texto"><div class="rotulo">' + rotulo + "</div>" +
      (descricao ? '<div class="descricao">' + descricao + "</div>" : "") +
      '<input type="range" min="' + min + '" max="' + max + '" step="' + passo + '" value="' + valor +
      '" data-setting-slider="' + chave + '" data-formato="' + formato + '" aria-label="' + rotulo + '"></div>' +
      '<span class="valor-slider" data-valor-de="' + chave + '">' + formatarValor(valor, formato) + "</span></div>";
  }
  function formatarValor(v, formato) {
    if (formato === "segundos") return v + "s";
    if (formato === "vezes") return String(v).replace(".", ",") + "×";
    if (formato === "minutos") return v === 0 ? "Desligado" : v === -1 ? "Fim do capítulo" : v + " min";
    if (formato === "porcento") return Math.round(v) + "%";
    if (formato === "porcento01") return Math.round(v * 100) + "%";
    if (formato === "px") return v + "px";
    return String(v);
  }
  function secaoAjustes(titulo, iconeNome, corpo) {
    return '<section class="cartao"><h2>' + icone(iconeNome) + " " + titulo + "</h2>" + corpo + "</section>";
  }

  /* ---------------- conta e Drive nos Ajustes ---------------- */
  function htmlContaPerfil(c) {
    var contaAtiva = !!(Conta && Conta.ativo());
    var logadoConta = contaAtiva && c.userId;
    var titulo = c.nome || "Conta";
    var detalhe = c.email || (c.teste
      ? "Sem conta: livros e estatísticas ficam só neste navegador."
      : "Entre para registrar suas estatísticas na conta.");
    var html =
      '<div class="linha-config"><div class="texto"><div class="rotulo">' + esc(titulo) + "</div>" +
      '<div class="descricao">' + esc(detalhe) + "</div></div>" +
"</div>";
    if (!contaAtiva) {
      html += '<p class="sub">Entre com e-mail/senha ou Google na tela inicial ' +
        "para as estatísticas ficarem registradas na conta.</p>";
    } else if (logadoConta) {
      var ultimo = Conta.ultimoSync();
      html += '<p class="sub">Estatísticas registradas na conta' +
        (ultimo ? " · sincronizado às " +
          new Date(ultimo).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
          : "") + ".</p>" +
        '<div class="acoes-linha">' +
        '<button type="button" class="btn btn-tonal" id="btn-sync-conta">' +
        icone("restore") + " Sincronizar agora</button></div>";
      if (Conta.erroSync() === "outro-dono") {
        html += '<p class="aviso">' + icone("warning") +
          "As estatísticas deste aparelho eram de outra conta. Elas não subiram " +
          "sozinhas para não misturar.</p>" +
          '<div class="acoes-linha"><button type="button" class="btn btn-tonal" id="btn-sync-forcar">' +
          "Enviar mesmo assim para esta conta</button></div>";
      }
    } else {
      html += '<p class="sub">Entre com e-mail/senha ou Google na tela inicial ' +
        "para as estatísticas ficarem registradas na conta.</p>";
    }
return html;
  }
  function ligarContaPerfil(main) {
    var btn = $("#btn-sync-conta", main);
    if (btn) btn.addEventListener("click", async function () {
      btn.disabled = true;
      var ok = await Conta.sincronizar();
      toast(ok ? "Estatísticas sincronizadas com a conta."
               : "Não sincronizou agora; continua guardado neste aparelho.");
      renderPerfil(main);
    });
    var forcar = $("#btn-sync-forcar", main);
    if (forcar) forcar.addEventListener("click", async function () {
      var ok = await Conta.sincronizar(true);
      toast(ok ? "Estatísticas enviadas para esta conta." : "Não sincronizou agora.");
      renderPerfil(main);
    });
  }

  function htmlDriveAjustes() {
    var cfg = Drive ? Drive.config() : {};
    var html =
      '<p class="sub">Para quem quiser: guarde no seu Google Drive uma cópia de ' +
      "<b>só o arquivo do livro</b> (o arquivo original importado), na pasta que você escolher. " +
      "Estatísticas, marcadores, progresso, áudio e texto extraído <b>não</b> vão para o Drive — " +
      "estatísticas ficam na conta/site.</p>";
    if (!Drive || !Drive.ativo()) return "";
    if (!Drive.conectado()) {
      html += '<p class="aviso">' + icone("shield") +
        "Ao conectar, o Google pede uma permissão extra, mínima: o app só enxerga " +
        "arquivos que ele mesmo guardar ou que você escolher — não vê o resto do seu Drive. " +
        "A permissão dura cerca de 1 hora e não fica guardada; sem o site aberto, nada é enviado.</p>" +
        (cfg.folderName
          ? '<p class="sub">Pasta escolhida: <b>' + esc(cfg.folderName) + "</b>" +
            (cfg.email ? " · " + esc(cfg.email) : "") + "</p>"
          : "") +
        '<div class="acoes-linha"><button type="button" class="btn btn-primario" id="btn-drive-conectar">' +
        icone("cloud_upload") + " Conectar Google Drive</button></div>";
      return html;
    }
    html += '<p class="sub">Conectado' + (cfg.email ? " como <b>" + esc(cfg.email) + "</b>" : "") +
      (cfg.folderName ? " · pasta <b>" + esc(cfg.folderName) + "</b>" : " · nenhuma pasta escolhida ainda") +
      ".</p>" +
      '<p class="sub">O app enxerga só os backups que ele guardar. Copiar um EPUB para a pasta ' +
      "pelo site do Drive não faz ele aparecer aqui. Os backups ocupam espaço da sua conta Google. " +
      "Pasta compartilhada expõe os livros a quem tem acesso a ela.</p>" +
      '<div class="acoes-linha">' +
      '<button type="button" class="btn btn-tonal" id="btn-drive-pasta">' +
      icone("folder_open") + " Escolher pasta</button>" +
      '<button type="button" class="btn btn-tonal" id="btn-drive-pasta-propria">' +
      icone("add") + " Criar pasta “Audiolivros — Backup”</button>" +
      (cfg.folderId
        ? '<button type="button" class="btn btn-primario" id="btn-drive-backup">' +
          icone("cloud_upload") + " Fazer backup dos livros</button>" +
          '<button type="button" class="btn btn-tonal" id="btn-drive-restaurar">' +
          icone("restore") + " Restaurar do Drive</button>"
        : "") +
      "</div>" +
      '<div id="drive-status" style="margin-top:10px"></div>' +
      '<div class="acoes-linha" style="margin-top:10px">' +
      '<button type="button" class="btn btn-texto" id="btn-drive-desconectar">Desconectar neste aparelho</button>' +
      '<button type="button" class="btn btn-texto" id="btn-drive-revogar">Revogar permissão no Google</button></div>';
    return html;
  }
  function atualizarDriveAjustes(main) {
    var alvo = $("#drive-ajustes", main);
    if (!alvo) return;
    alvo.innerHTML = htmlDriveAjustes();
    ligarDriveAjustes(main);
  }
  function ligarDriveAjustes(main) {
    var conectar = $("#btn-drive-conectar", main);
    if (conectar) conectar.addEventListener("click", async function () {
      conectar.disabled = true;
      try {
        await Drive.conectar(conta().email || "");
        toast("Drive conectado. Agora escolha a pasta do backup.");
      } catch (e) {
        toast(e && e.message ? e.message : "Não conectou ao Drive.");
      }
      atualizarDriveAjustes(main);
    });
    var pasta = $("#btn-drive-pasta", main);
    if (pasta) pasta.addEventListener("click", async function () {
      try {
        var escolhida = await Drive.escolherPasta();
        toast("Pasta do backup: " + escolhida.folderName);
      } catch (e) { toast(e && e.message ? e.message : "Pasta não escolhida."); }
      atualizarDriveAjustes(main);
    });
    var propria = $("#btn-drive-pasta-propria", main);
    if (propria) propria.addEventListener("click", async function () {
      try {
        var criada = await Drive.criarPastaPropria();
        toast("Pasta do backup: " + criada.folderName);
      } catch (e) { toast(e && e.message ? e.message : "Não criei a pasta."); }
      atualizarDriveAjustes(main);
    });
    var backup = $("#btn-drive-backup", main);
    if (backup) backup.addEventListener("click", function () { backupTodosDrive(main); });
    var restaurar = $("#btn-drive-restaurar", main);
    if (restaurar) restaurar.addEventListener("click", function () { dialogoRestaurarDrive(main); });
    var desconectar = $("#btn-drive-desconectar", main);
    if (desconectar) desconectar.addEventListener("click", function () {
      Drive.desconectarLocal();
      toast("Drive desconectado neste aparelho. Permissão e arquivos continuam no Google.");
      atualizarDriveAjustes(main);
    });
    var revogar = $("#btn-drive-revogar", main);
    if (revogar) revogar.addEventListener("click", function () {
      abrirDialogo("<h2>Revogar a permissão no Google?</h2>" +
        "<p>O app perde o acesso ao Drive e a permissão do login Google também é revogada " +
        "(você entra de novo quando quiser). Os arquivos de backup <b>não</b> são apagados.</p>" +
        '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Cancelar</button>' +
        '<button type="button" class="btn btn-perigo" id="dlg-revogar">Revogar</button></div>');
      $("#dlg-revogar").addEventListener("click", async function () {
        fecharDialogo();
        var revogou = await Drive.revogar();
        toast(revogou ? "Permissão revogada no Google."
          : "Não revoguei: conecte o Drive primeiro ou remova o acesso em myaccount.google.com.");
        atualizarDriveAjustes(main);
      });
    });
  }
  var backupDriveRodando = false;
  async function backupTodosDrive(main) {
    if (backupDriveRodando) return;
    backupDriveRodando = true;
    var btnBackup = $("#btn-drive-backup", main);
    if (btnBackup) btnBackup.disabled = true;
    var status = $("#drive-status", main);
    function mostrar(txt) {
      if (status) status.innerHTML = '<p class="card-meta">' + icone("schedule") + esc(txt) + "</p>";
    }
    try {
      var metas = await DB.allOriginalMeta();
      var porLivro = {};
      metas.forEach(function (m) { porLivro[m.livroId] = m; });
      var comOriginal = livros.filter(function (l) { return porLivro[l.id]; });
      var semOriginal = livros.length - comOriginal.length;
      if (!comOriginal.length) {
        mostrar("Nenhum livro tem o arquivo original neste aparelho ainda. " +
          "Importe um livro novo ou anexe o original na página do livro.");
        return;
      }
      var enviados = 0, jaEstavam = 0, falhas = 0;
      for (var i = 0; i < comOriginal.length; i++) {
        var livro = comOriginal[i];
        var meta = porLivro[livro.id];
        mostrar("Backup " + (i + 1) + " de " + comOriginal.length + ": " + livro.titulo + "…");
        try {
          var blob = await DB.getOriginalBlob(livro.id);
          var resultado = await Drive.backupLivro(livro, meta, blob, function (feito, total) {
            mostrar("Enviando “" + livro.titulo + "”: " + fmtMB(feito) + " de " + fmtMB(total) + "…");
          });
          await DB.updateOriginalMeta(livro.id, {
            driveFileId: resultado.fileId, backupEm: Date.now()
          });
          if (resultado.jaEstava) jaEstavam++; else enviados++;
        } catch (e) {
          falhas++;
          if (!Drive.conectado()) throw e;
        }
      }
      mostrar("Backup pronto: " + enviados + " enviado(s), " + jaEstavam +
        " já estava(m) lá" + (falhas ? ", " + falhas + " falhou(aram)" : "") +
        (semOriginal ? ". " + semOriginal + " livro(s) sem arquivo original neste aparelho " +
          "(anexe na página do livro para incluir)." : "."));
      toast("Backup no Drive concluído.");
    } catch (e) {
      atualizarDriveAjustes(main);
      var statusNovo = $("#drive-status", main);
      if (statusNovo) {
        statusNovo.innerHTML = '<p class="aviso">' + icone("warning") +
          esc(e && e.message ? e.message : "O backup falhou.") + "</p>";
      }
      toast(e && e.message ? e.message : "O backup falhou.");
    } finally {
      backupDriveRodando = false;
      var btn = $("#btn-drive-backup", main);
      if (btn) btn.disabled = false;
    }
  }
  async function dialogoRestaurarDrive(main) {
    abrirDialogo("<h2>Restaurar do Drive</h2><p>Procurando os backups guardados pelo app…</p>");
    try {
      var arquivos = await Drive.listarBackups();
      var metas = DB && DB.allOriginalMeta ? await DB.allOriginalMeta() : [];
      var hashesLocais = {};
      metas.forEach(function (m) { if (m.sha256) hashesLocais[m.sha256] = true; });
      if (!arquivos.length) {
        abrirDialogo("<h2>Restaurar do Drive</h2>" +
          "<p>Nenhum backup guardado pelo app foi encontrado. Só aparecem os livros " +
          "que o próprio Audiolivros enviou.</p>" +
          '<div class="acoes"><button type="button" class="btn btn-primario" data-fechar>Entendi</button></div>');
        return;
      }
      abrirDialogo("<h2>Restaurar do Drive</h2>" +
        "<p>Baixa o arquivo original e importa de novo (você confirma os dados). " +
        "Progresso, marcadores e estatísticas não vêm do Drive.</p>" +
        arquivos.map(function (f) {
          var jaTem = f.appProperties && hashesLocais[f.appProperties.sha256];
          return '<div class="linha-config"><div class="texto"><div class="rotulo">' +
            esc(f.name || "Livro") + '</div><div class="descricao">' +
            fmtMB(Number(f.size) || 0) +
            (jaTem ? " · já está na biblioteca" : "") + "</div></div>" +
            (jaTem ? '<span class="selo-futuro">Na biblioteca</span>'
              : '<button type="button" class="btn btn-tonal" data-restaurar="' + esc(f.id) +
                '" data-nome="' + esc(f.name || "livro.epub") + '">' +
                icone("download") + " Restaurar</button>") + "</div>";
        }).join("") +
        '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Fechar</button></div>');
      $$("[data-restaurar]").forEach(function (b) {
        b.addEventListener("click", async function () {
          b.disabled = true;
          b.textContent = "Baixando…";
          try {
            var blob = await Drive.baixarBackup(b.dataset.restaurar);
            if (blob.size > 200 * 1000 * 1000) throw new Error("Arquivo maior que o limite de importação.");
            var file = new File([blob], b.dataset.nome, { type: blob.type || "" });
            fecharDialogo();
            processarArquivo(file);
          } catch (e) {
            b.disabled = false;
            b.textContent = "Restaurar";
            toast(e && e.message ? e.message : "Não consegui baixar do Drive.");
          }
        });
      });
    } catch (e) {
      abrirDialogo("<h2>Restaurar do Drive</h2><p>" +
        esc(e && e.message ? e.message : "Não consegui listar os backups.") + "</p>" +
        '<div class="acoes"><button type="button" class="btn btn-primario" data-fechar>Entendi</button></div>');
    }
  }

  /* ---------------- perfil completo e foto ---------------- */
  var fotoPerfilUrl = "";
  var fotoPerfilBlob = null;
  function iniciaisPerfil() {
    var c = conta();
    var base = String(c.nome || c.email || "").trim();
    if (!base) return "";
    var partes = base.replace(/@.*$/, "").split(/[\s._-]+/).filter(Boolean);
    return ((partes[0] || "")[0] || "") + ((partes[1] || "")[0] || "");
  }
  function fotoAtualUrl() {
    var c = conta();
    if ((c.fotoOrigem === "local" || c.fotoOrigem === "drive") && fotoPerfilUrl) return fotoPerfilUrl;
    if (c.fotoOrigem === "nenhuma" || c.fotoOrigem === "local" || c.fotoOrigem === "drive") return "";
    var google = c.fotoGoogle || c.foto || "";
    return fotoSegura(google) ? google : "";
  }
  function avatarHtml() {
    var url = fotoAtualUrl();
    if (url) return '<img src="' + esc(url) + '" alt="" referrerpolicy="no-referrer">';
    var ini = iniciaisPerfil();
    return ini ? '<span class="avatar-iniciais" aria-hidden="true">' + esc(ini.toUpperCase()) + "</span>"
               : icone("person");
  }
  async function carregarFotoLocal() {
    if (!DB || !DB.getProfilePhoto) return;
    try {
      var blob = await DB.getProfilePhoto();
      if (blob && blob.size) {
        fotoPerfilBlob = blob;
        if (fotoPerfilUrl) URL.revokeObjectURL(fotoPerfilUrl);
        fotoPerfilUrl = URL.createObjectURL(blob);
      }
    } catch (e) {}
    atualizarAvatar();
    if (vista === "perfil") renderPerfil($("#conteudo"));
  }
  function definirFotoLocal(blob) {
    fotoPerfilBlob = blob || null;
    if (fotoPerfilUrl) URL.revokeObjectURL(fotoPerfilUrl);
    fotoPerfilUrl = blob ? URL.createObjectURL(blob) : "";
    atualizarAvatar();
  }
  async function salvarDadosPerfil() {
    var c = conta();
    salvarSettings();
    atualizarAvatar();
    if (c.userId && Conta && Conta.salvarPerfil) {
      await Conta.salvarPerfil({
        nome: c.nome || "", bio: c.bio || "", cidade: c.cidade || "",
        nascimento: c.nascimento || "", fotoOrigem: c.fotoOrigem || "",
        fotoDriveId: c.fotoDriveId || "", fotoForma: c.fotoForma || "circulo"
      });
    }
  }
  function textoOndeFoto() {
    var c = conta();
    if (c.fotoOrigem === "drive") return "Sua foto fica guardada na pasta do seu Google Drive que você escolheu para o backup, com uma cópia neste aparelho para abrir rápido. Ela não pesa no site.";
    if (c.fotoOrigem === "local") return "Sua foto fica guardada só neste aparelho. Quando conectar o Google Drive em Ajustes, você pode enviá-la para a pasta do backup.";
    if (fotoAtualUrl()) return "Você está usando a foto da sua conta Google. Troque quando quiser: a foto nova fica neste aparelho ou, com o Drive conectado, na pasta do seu backup.";
    return "Sem foto, mostramos suas iniciais. Ao escolher uma, ela fica neste aparelho ou, com o Drive conectado, na pasta do seu backup — sem pesar no site.";
  }
  function renderPerfil(main) {
    var c = conta();
    var logado = !!c.userId;
    var concluidos = livros.filter(function (l) { return statusLivro(l) === "concluido"; }).length;
    var ouvindo = livros.filter(function (l) { return statusLivro(l) === "ouvindo"; }).length;
    var totalCapitulos = livros.reduce(function (s, l) { return s + (l.totalCapitulos || 0); }, 0);
    var driveCfg = Drive ? Drive.config() : {};
    var driveTexto = Drive && Drive.conectado()
      ? "Google Drive conectado" + (driveCfg.folderName ? " · pasta “" + driveCfg.folderName + "”" : " · escolha uma pasta em Ajustes")
      : (driveCfg.folderName ? "Pasta do backup: “" + driveCfg.folderName + "” (Drive não conectado agora)" : "Backup no Google Drive não conectado");
    var hojeIso = new Date().toISOString().slice(0, 10);
    main.innerHTML =
      '<div class="cabecalho-pagina"><h1 tabindex="-1">Seu perfil</h1><p>Personalize como você aparece e veja sua leitura.</p></div>' +
      '<section class="cartao perfil-hero">' +
        '<div class="perfil-foto-wrap"><button type="button" class="perfil-foto' + (c.fotoForma === "quadrado" ? " quadrada" : "") + '" id="btn-foto-perfil" aria-label="Trocar ou ajustar sua foto de perfil">' +
          avatarHtml() + '</button>' +
          '<button type="button" class="perfil-foto-badge" id="btn-foto-badge" aria-label="Editar foto de perfil">' + icone("photo_camera") + "</button></div>" +
        '<div class="perfil-hero-info"><h2>' + esc(c.nome || "Seu perfil") + "</h2>" +
          (c.email ? '<p class="sub">' + icone("mail") + " " + esc(c.email) + "</p>" : "") +
          (c.bio ? '<p class="perfil-bio">' + esc(c.bio) + "</p>" : "") +
          '<div class="etiquetas"><span class="etiqueta">' +
            (logado ? (c.provedor === "google" ? "Conta Google" : "Conta por e-mail") : "Sem conta — só neste aparelho") +
            "</span>" +
            (c.cidade ? '<span class="etiqueta">' + icone("location_on") + " " + esc(c.cidade) + "</span>" : "") +
          "</div>" +
          '<div class="acoes-linha"><button type="button" class="btn btn-tonal" id="btn-trocar-foto">' + icone("photo_camera") + " Trocar foto</button>" +
          '<button type="button" class="btn btn-texto" data-nav="ajustes">' + icone("settings") + " Ajustes</button></div>" +
          '<p class="sub">' + esc(textoOndeFoto()) + "</p>" +
        "</div></section>" +
      '<div class="ajustes-grade">' +
      secaoAjustes("Sobre você", "person",
        '<form id="form-perfil">' +
        '<label class="campo">Nome de exibição<input id="perfil-nome" type="text" maxlength="80" autocomplete="name" value="' + esc(c.nome || "") + '" placeholder="Como quer ser chamado"></label>' +
        (c.email ? '<label class="campo">E-mail<input type="email" value="' + esc(c.email) + '" readonly><small>Vem da sua conta e não muda por aqui.</small></label>' : "") +
        '<label class="campo">Bio (opcional)<textarea id="perfil-bio" rows="3" maxlength="280" placeholder="Uma frase sobre você e suas leituras">' + esc(c.bio || "") + '</textarea><small><span id="perfil-bio-conta">' + String(c.bio || "").length + '</span>/280</small></label>' +
        '<div class="grade-campos">' +
        '<label class="campo">Cidade (opcional)<input id="perfil-cidade" type="text" maxlength="80" autocomplete="address-level2" value="' + esc(c.cidade || "") + '" placeholder="Sua cidade"></label>' +
        '<label class="campo">Data de nascimento (opcional)<input id="perfil-nascimento" type="date" max="' + hojeIso + '" value="' + esc(c.nascimento || "") + '"></label>' +
        "</div>" +
        '<p class="sub">' + (logado ? "Ao salvar, fica guardado na sua conta." : "Sem conta, fica guardado só neste aparelho.") + "</p>" +
        '<div class="acoes-linha"><button type="submit" class="btn btn-primario" id="btn-salvar-perfil">' + icone("check") + " Salvar perfil</button></div>" +
        "</form>") +
      secaoAjustes("Estatísticas de leitura", "bar_chart",
        '<div class="estatisticas">' +
        '<div class="estatistica"><b>' + livros.length + "</b><span>livros</span></div>" +
        '<div class="estatistica"><b>' + ouvindo + "</b><span>ouvindo</span></div>" +
        '<div class="estatistica"><b>' + concluidos + "</b><span>concluídos</span></div>" +
        '<div class="estatistica"><b>' + totalCapitulos + "</b><span>capítulos</span></div>" +
        '<div class="estatistica"><b id="stat-hoje">…</b><span>ouvidas hoje</span></div>' +
        '<div class="estatistica"><b id="stat-semana">…</b><span>ouvidas em 7 dias</span></div>' +
        '<div class="estatistica"><b id="stat-total">…</b><span>ouvidas no total</span></div></div>' +
        '<p class="sub" style="margin-top:12px">' +
        (logado ? "Suas estatísticas ficam registradas na conta e voltam em outro aparelho." : "Sem conta, suas estatísticas ficam só neste aparelho.") + "</p>") +
      secaoAjustes("Conta e backup", "shield",
        htmlContaPerfil(c) +
        '<div class="linha-config"><div class="texto"><div class="rotulo">Backup e foto no Drive</div>' +
        '<div class="descricao">' + esc(driveTexto) + "</div></div></div>" +
        '<div class="acoes-linha"><button type="button" class="btn btn-tonal" data-nav="ajustes">' + icone("settings") + " Gerenciar em Ajustes</button>" +
        (c.fotoOrigem === "local" && fotoPerfilBlob
          ? '<button type="button" class="btn btn-tonal" id="btn-foto-drive">' + icone("cloud_upload") + " Enviar foto para o Drive</button>" : "") +
        (c.fotoOrigem === "drive" && c.fotoDriveId && !fotoPerfilBlob
          ? '<button type="button" class="btn btn-tonal" id="btn-foto-carregar">' + icone("download") + " Carregar foto do Drive</button>" : "") +
        (c.fotoDrivePendente
          ? '<button type="button" class="btn btn-tonal" id="btn-foto-pendente">' + icone("delete") + " Apagar cópia antiga do Drive</button>" : "") +
        "</div>" +
        '<p class="aviso">' + icone("shield") + "Seus livros ficam neste aparelho. O backup opcional no Drive guarda só o arquivo do livro e, se você enviar, a foto de perfil.</p>") +
      "</div>" +
      '<div class="acoes-linha perfil-sair">' +
        (logado || c.teste
          ? '<button type="button" class="btn btn-contorno" id="btn-sair">' + icone("logout") + (logado ? " Sair da conta" : " Voltar à tela inicial") + "</button>"
          : '<button type="button" class="btn btn-primario" id="btn-entrar-perfil">Entrar ou criar conta</button>') +
      "</div>";
    $("#btn-foto-perfil", main).addEventListener("click", menuFotoPerfil);
    $("#btn-foto-badge", main).addEventListener("click", menuFotoPerfil);
    $("#btn-trocar-foto", main).addEventListener("click", function () { $("#input-foto").click(); });
    var bio = $("#perfil-bio", main);
    bio.addEventListener("input", function () { $("#perfil-bio-conta", main).textContent = bio.value.length; });
    $("#form-perfil", main).addEventListener("submit", async function (e) {
      e.preventDefault();
      var btn = $("#btn-salvar-perfil", main); btn.disabled = true;
      settings.conta = Object.assign({}, conta(), {
        nome: $("#perfil-nome", main).value.trim().slice(0, 80),
        bio: bio.value.trim().slice(0, 280),
        cidade: $("#perfil-cidade", main).value.trim().slice(0, 80),
        nascimento: $("#perfil-nascimento", main).value || ""
      });
      try {
        await salvarDadosPerfil();
        toast("Perfil salvo.");
        renderPerfil(main);
      } catch (err) {
        salvarSettings(); atualizarAvatar();
        toast(erroAmigavel(err, "Não consegui salvar na conta agora. Ficou guardado neste aparelho; tente de novo."));
      } finally { btn.disabled = false; }
    });
    ligarContaPerfil(main);
    var sairBtn = $("#btn-sair", main);
    if (sairBtn) sairBtn.addEventListener("click", sair);
    var entrarBtn = $("#btn-entrar-perfil", main);
    if (entrarBtn) entrarBtn.addEventListener("click", sair);
    var enviarBtn = $("#btn-foto-drive", main);
    if (enviarBtn) enviarBtn.addEventListener("click", enviarFotoParaDrive);
    var carregarBtn = $("#btn-foto-carregar", main);
    if (carregarBtn) carregarBtn.addEventListener("click", carregarFotoDoDrive);
    var pendenteBtn = $("#btn-foto-pendente", main);
    if (pendenteBtn) pendenteBtn.addEventListener("click", async function () {
      var idPendente = conta().fotoDrivePendente;
      try {
        if (!Drive.conectado()) await Drive.conectar();
        var ok = await Drive.apagarArquivo(idPendente);
        if (!ok) throw new Error("não apagou");
        var nova = Object.assign({}, conta(), { fotoDrivePendente: "" });
        if (nova.fotoDriveId === idPendente && nova.fotoOrigem !== "drive") nova.fotoDriveId = "";
        settings.conta = nova;
        try { await salvarDadosPerfil(); } catch (e) { salvarSettings(); }
        toast("Cópia antiga apagada do Drive.");
        renderPerfil(main);
      } catch (e) { toast("Não consegui apagar a cópia antiga agora. Tente de novo."); }
    });
    if (DB && DB.listeningSecondsSince) {
      var fmtSeg = function (seg) {
        seg = Math.round(Number(seg) || 0);
        return seg < 60 ? seg + "s" : (fmtDuracao(seg / 60) || "0 min");
      };
      var hoje = new Date(); hoje.setHours(0, 0, 0, 0);
      var semana = new Date(hoje); semana.setDate(semana.getDate() - 6);
      Promise.all([DB.listeningSecondsSince(hoje), DB.listeningSecondsSince(semana),
        DB.listeningSecondsSince("2000-01-01")]).then(function (vals) {
        if (vista !== "perfil") return;
        var a = $("#stat-hoje"), b = $("#stat-semana"), d = $("#stat-total");
        if (a) a.textContent = fmtSeg(vals[0]);
        if (b) b.textContent = fmtSeg(vals[1]);
        if (d) d.textContent = fmtSeg(vals[2]);
      }).catch(function () {});
    }
  }
  function menuFotoPerfil() {
    var c = conta();
    var temGoogle = fotoSegura(c.fotoGoogle || "");
    var html = '<h2 id="dialogo-titulo">Foto de perfil</h2><p>' + esc(textoOndeFoto()) + '</p><div class="menu-opcoes">' +
      '<button type="button" id="foto-menu-trocar">' + icone("upload") + " Escolher foto do aparelho</button>" +
      (fotoPerfilBlob ? '<button type="button" id="foto-menu-ajustar">' + icone("edit") + " Ajustar foto atual</button>" : "") +
      (c.fotoOrigem === "local" && fotoPerfilBlob ? '<button type="button" id="foto-menu-drive">' + icone("cloud_upload") + " Enviar para o meu Drive</button>" : "") +
      (c.fotoOrigem === "drive" && c.fotoDriveId && !fotoPerfilBlob ? '<button type="button" id="foto-menu-carregar">' + icone("download") + " Carregar do meu Drive</button>" : "") +
      (temGoogle && c.fotoOrigem !== "google" ? '<button type="button" id="foto-menu-google">' + icone("person") + " Usar foto do Google</button>" : "") +
      (fotoAtualUrl() || fotoPerfilBlob ? '<button type="button" id="foto-menu-remover">' + icone("delete") + " Remover foto</button>" : "") +
      '<button type="button" data-fechar>' + icone("close") + " Cancelar</button></div>";
    abrirDialogo(html);
    $("#foto-menu-trocar").addEventListener("click", function () { fecharDialogo(); $("#input-foto").click(); });
    var ajustar = $("#foto-menu-ajustar");
    if (ajustar) ajustar.addEventListener("click", function () { abrirEditorFoto(fotoPerfilBlob); });
    var drv = $("#foto-menu-drive");
    if (drv) drv.addEventListener("click", function () { fecharDialogo(); enviarFotoParaDrive(); });
    var car = $("#foto-menu-carregar");
    if (car) car.addEventListener("click", function () { fecharDialogo(); carregarFotoDoDrive(); });
    var goo = $("#foto-menu-google");
    if (goo) goo.addEventListener("click", function () { fecharDialogo(); usarFotoGoogle(); });
    var rem = $("#foto-menu-remover");
    if (rem) rem.addEventListener("click", function () { confirmarRemoverFoto(); });
  }
  async function apagarFotoDriveSePossivel() {
    var c = conta();
    if (!c.fotoDriveId || !Drive) return true;
    try {
      if (!Drive.conectado()) await Drive.conectar();
      return await Drive.apagarArquivo(c.fotoDriveId);
    } catch (e) { return false; }
  }
  function pendentePreservado(novoId) {
    var atual = conta().fotoDrivePendente || "";
    if (atual && atual !== novoId) return atual;
    return novoId || "";
  }
  async function usarFotoGoogle() {
    var apagou = await apagarFotoDriveSePossivel();
    if (DB) await DB.deleteProfilePhoto();
    definirFotoLocal(null);
    settings.conta = Object.assign({}, conta(), { fotoOrigem: "google", fotoDriveId: apagou ? "" : conta().fotoDriveId, fotoDrivePendente: pendentePreservado(apagou ? "" : conta().fotoDriveId) });
    try { await salvarDadosPerfil(); } catch (e) { salvarSettings(); }
    atualizarAvatar();
    toast(apagou ? "Agora você está usando a foto do Google."
                 : "Foto do Google em uso. A cópia antiga pode continuar na pasta do seu Drive.");
    if (vista === "perfil") renderPerfil($("#conteudo"));
  }
  function confirmarRemoverFoto() {
    abrirDialogo('<h2 id="dialogo-titulo">Remover sua foto?</h2>' +
      "<p>Você volta a aparecer com suas iniciais. Se a foto estiver no seu Drive, tentamos apagar de lá também.</p>" +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Cancelar</button>' +
      '<button type="button" class="btn btn-primario" id="foto-remover-confirmar">' + icone("delete") + " Remover foto</button></div>");
    $("#foto-remover-confirmar").addEventListener("click", async function () {
      fecharDialogo();
      var apagou = await apagarFotoDriveSePossivel();
      if (DB) await DB.deleteProfilePhoto();
      definirFotoLocal(null);
      settings.conta = Object.assign({}, conta(), { fotoOrigem: "nenhuma", fotoDriveId: apagou ? "" : conta().fotoDriveId, fotoDrivePendente: pendentePreservado(apagou ? "" : conta().fotoDriveId) });
      try { await salvarDadosPerfil(); } catch (e) { salvarSettings(); }
      atualizarAvatar();
      toast(apagou ? "Foto removida." : "Foto removida daqui. A cópia pode continuar na pasta do seu Drive.");
      if (vista === "perfil") renderPerfil($("#conteudo"));
    });
  }
  async function garantirDriveComPasta() {
    if (!Drive || !Drive.ativo()) throw new Error("O backup no Drive não está disponível agora.");
    if (!Drive.conectado()) await Drive.conectar();
    if (!Drive.config().folderId) await Drive.escolherPasta();
    if (!Drive.config().folderId) throw new Error("Escolha a pasta do backup para guardar a foto.");
  }
  async function enviarFotoParaDrive() {
    if (!fotoPerfilBlob) { toast("Escolha uma foto primeiro."); return; }
    try {
      toast("Enviando sua foto para o Drive…");
      await garantirDriveComPasta();
      var antigo = conta().fotoDriveId || "";
      var res = await Drive.enviarFotoPerfil(fotoPerfilBlob);
      settings.conta = Object.assign({}, conta(), { fotoOrigem: "drive", fotoDriveId: res.fileId });
      try { await salvarDadosPerfil(); } catch (e) { salvarSettings(); }
      if (antigo && antigo !== res.fileId) {
        var apagouAntigo = await Drive.apagarArquivo(antigo).catch(function () { return false; });
        if (!apagouAntigo) { settings.conta = Object.assign({}, conta(), { fotoDrivePendente: antigo }); salvarSettings(); }
      }
      toast("Foto guardada na pasta do seu Drive.");
      if (vista === "perfil") renderPerfil($("#conteudo"));
    } catch (e) {
      toast(erroAmigavel(e, "Não consegui enviar a foto para o Drive agora. Ela continua neste aparelho."));
    }
  }
  async function carregarFotoDoDrive() {
    var c = conta();
    if (!c.fotoDriveId) return;
    try {
      toast("Carregando sua foto do Drive…");
      if (!Drive.conectado()) await Drive.conectar();
      var blob = await Drive.baixarArquivo(c.fotoDriveId);
      var cabeca = blob ? new Uint8Array(await blob.slice(0, 12).arrayBuffer()) : new Uint8Array();
      var ehJpeg = cabeca[0] === 0xff && cabeca[1] === 0xd8;
      var ehPng = cabeca[0] === 0x89 && cabeca[1] === 0x50;
      var ehWebp = cabeca[0] === 0x52 && cabeca[8] === 0x57;
      if (!blob || !blob.size || blob.size > 2 * 1024 * 1024 || !(ehJpeg || ehPng || ehWebp)) {
        throw new Error("A foto guardada no Drive não veio como imagem válida.");
      }
      if (DB) await DB.putProfilePhoto(blob);
      definirFotoLocal(blob);
      toast("Foto carregada do seu Drive.");
      if (vista === "perfil") renderPerfil($("#conteudo"));
    } catch (e) {
      toast(erroAmigavel(e, "Não consegui carregar a foto do Drive agora."));
    }
  }
  async function abrirEditorFoto(arquivo) {
    if (!arquivo) return;
    if (arquivo.size > 15 * 1024 * 1024) { toast("Essa imagem é grande demais. Escolha uma de até 15 MB."); return; }
    if (arquivo.type && !/^image\/(jpeg|png|webp|gif|bmp|avif)$/.test(arquivo.type)) { toast("Escolha uma foto JPG, PNG ou WebP."); return; }
    var img;
    try {
      if (window.createImageBitmap) img = await createImageBitmap(arquivo, { imageOrientation: "from-image" });
      else throw new Error("sem bitmap");
    } catch (e) {
      try {
        img = await new Promise(function (resolve, reject) {
          var url = URL.createObjectURL(arquivo);
          var el = new Image();
          el.onload = function () { URL.revokeObjectURL(url); resolve(el); };
          el.onerror = function () { URL.revokeObjectURL(url); reject(new Error("imagem")); };
          el.src = url;
        });
      } catch (e2) {
        toast("Não consegui abrir essa imagem neste aparelho. Tente uma foto JPG ou PNG.");
        return;
      }
    }
    var iw = img.width || img.naturalWidth, ih = img.height || img.naturalHeight;
    if (!iw || !ih) { toast("Não consegui abrir essa imagem."); return; }
    if (iw > 8000 || ih > 8000 || iw * ih > 40000000) { toast("Essa imagem é grande demais. Escolha uma foto menor."); return; }
    var estado = { zoom: 1, x: 0, y: 0, giro: 0, forma: conta().fotoForma === "quadrado" ? "quadrado" : "circulo" };
    abrirDialogo(
      '<h2 id="dialogo-titulo">Ajustar foto</h2>' +
      "<p>Arraste para posicionar. Use o zoom e o giro até ficar do seu jeito.</p>" +
      '<div class="editor-foto"><canvas id="editor-canvas" width="640" height="640" tabindex="0" ' +
      'aria-label="Prévia do recorte da foto. Arraste ou use as setas para mover; mais e menos para zoom."></canvas>' +
      '<div class="editor-mascara ' + estado.forma + '" id="editor-mascara" aria-hidden="true"></div></div>' +
      '<div class="editor-previas" aria-hidden="true">' +
      '<span class="editor-previa-grande' + (estado.forma === "quadrado" ? " quadrada" : "") + '"><canvas id="editor-previa-grande" width="192" height="192"></canvas><small>Perfil</small></span>' +
      '<span class="editor-previa-pequena"><canvas id="editor-previa-pequena" width="96" height="96"></canvas><small>Topo</small></span>' +
      '<span class="editor-previa-nome"><b>' + esc(conta().nome || "Seu perfil") + "</b><small>" + esc(conta().email || "") + "</small></span></div>" +
      '<div class="linha-config"><div class="texto"><div class="rotulo">' + icone("zoom_in") + " Zoom</div>" +
      '<input type="range" id="editor-zoom" min="1" max="3" step="0.01" value="1" aria-label="Zoom da foto"></div>' +
      '<span class="valor-slider" id="editor-zoom-valor">100%</span></div>' +
      '<div class="acoes-linha editor-acoes">' +
      '<button type="button" class="btn btn-tonal" id="editor-girar">' + icone("rotate_right") + " Girar</button>" +
      '<button type="button" class="btn btn-tonal" id="editor-forma" aria-pressed="' + (estado.forma === "quadrado") + '">' + (estado.forma === "quadrado" ? "Recorte circular" : "Recorte quadrado") + '</button>' +
      '<button type="button" class="btn btn-texto" id="editor-centrar">' + icone("restart_alt") + " Centralizar</button></div>" +
      (Drive && Drive.conectado() && Drive.config().folderId
        ? '<label class="linha-config"><span class="texto"><span class="rotulo">Guardar também no meu Drive</span>' +
          '<span class="descricao">Na pasta “' + esc(Drive.config().folderName || "do backup") + '”, junto do backup. Desmarque para deixar só neste aparelho.</span></span>' +
          '<input type="checkbox" id="editor-drive" style="width:26px;height:26px;accent-color:var(--primary)"' +
          (conta().fotoOrigem === "drive" ? " checked" : "") + "></label>"
        : '<p class="sub">A foto fica guardada neste aparelho. Com o Drive conectado em Ajustes, você pode enviá-la para a pasta do backup.</p>') +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Cancelar</button>' +
      '<button type="button" class="btn btn-primario" id="editor-usar">' + icone("check") + " Usar esta foto</button></div>");
    var dialogo = $("#dialogo");
    dialogo.classList.add("dialogo-editor");
    dialogo.addEventListener("close", function aoFechar() {
      dialogo.classList.remove("dialogo-editor");
      dialogo.removeEventListener("close", aoFechar);
      if (img.close) img.close();
    });
    var canvas = $("#editor-canvas");
    function desenharEm(ctx, tamanho) {
      var giro = estado.giro % 360;
      var troca = giro === 90 || giro === 270;
      var larg = troca ? ih : iw, alt = troca ? iw : ih;
      var escala = Math.max(tamanho / larg, tamanho / alt) * estado.zoom;
      var maxX = Math.max(0, (larg * escala - tamanho) / 2) * 640 / tamanho;
      var maxY = Math.max(0, (alt * escala - tamanho) / 2) * 640 / tamanho;
      estado.x = Math.max(-maxX, Math.min(maxX, estado.x));
      estado.y = Math.max(-maxY, Math.min(maxY, estado.y));
      ctx.save();
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, tamanho, tamanho);
      ctx.translate(tamanho / 2 + estado.x * tamanho / 640, tamanho / 2 + estado.y * tamanho / 640);
      ctx.rotate(giro * Math.PI / 180);
      ctx.scale(escala, escala);
      ctx.drawImage(img, -iw / 2, -ih / 2, iw, ih);
      ctx.restore();
    }
    function desenhar() {
      desenharEm(canvas.getContext("2d"), 640);
      desenharEm($("#editor-previa-grande").getContext("2d"), 192);
      desenharEm($("#editor-previa-pequena").getContext("2d"), 96);
      $("#editor-zoom-valor").textContent = Math.round(estado.zoom * 100) + "%";
    }
    desenhar();
    var arrastando = null;
    canvas.addEventListener("pointerdown", function (e) {
      arrastando = { x: e.clientX, y: e.clientY, ox: estado.x, oy: estado.y };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener("pointermove", function (e) {
      if (!arrastando) return;
      var fator = 640 / canvas.getBoundingClientRect().width;
      estado.x = Math.max(-320, Math.min(320, arrastando.ox + (e.clientX - arrastando.x) * fator));
      estado.y = Math.max(-320, Math.min(320, arrastando.oy + (e.clientY - arrastando.y) * fator));
      desenhar();
    });
    ["pointerup", "pointercancel"].forEach(function (ev) {
      canvas.addEventListener(ev, function () { arrastando = null; });
    });
    canvas.addEventListener("keydown", function (e) {
      var passo = e.shiftKey ? 24 : 8;
      if (e.key === "ArrowLeft") estado.x -= passo;
      else if (e.key === "ArrowRight") estado.x += passo;
      else if (e.key === "ArrowUp") estado.y -= passo;
      else if (e.key === "ArrowDown") estado.y += passo;
      else if (e.key === "+" || e.key === "=") estado.zoom = Math.min(3, estado.zoom + 0.05);
      else if (e.key === "-") estado.zoom = Math.max(1, estado.zoom - 0.05);
      else return;
      e.preventDefault();
      $("#editor-zoom").value = estado.zoom;
      desenhar();
    });
    $("#editor-zoom").addEventListener("input", function (e) { estado.zoom = Number(e.target.value); desenhar(); });
    $("#editor-girar").addEventListener("click", function () { estado.giro = (estado.giro + 90) % 360; desenhar(); });
    $("#editor-centrar").addEventListener("click", function () {
      estado.x = 0; estado.y = 0; estado.zoom = 1; estado.giro = 0;
      $("#editor-zoom").value = 1; desenhar();
    });
    $("#editor-forma").addEventListener("click", function (e) {
      estado.forma = estado.forma === "circulo" ? "quadrado" : "circulo";
      $("#editor-mascara").className = "editor-mascara " + estado.forma;
      document.querySelector(".editor-previa-grande").classList.toggle("quadrada", estado.forma === "quadrado");
      e.currentTarget.textContent = estado.forma === "circulo" ? "Recorte quadrado" : "Recorte circular";
      e.currentTarget.setAttribute("aria-pressed", String(estado.forma === "quadrado"));
    });
    $("#editor-usar").addEventListener("click", async function (e) {
      var btn = e.currentTarget; btn.disabled = true; btn.textContent = "Guardando a foto…";
      try {
        var saida = document.createElement("canvas");
        saida.width = 512; saida.height = 512;
        desenharEm(saida.getContext("2d"), 512);
        var blob = await new Promise(function (resolve) { saida.toBlob(resolve, "image/jpeg", 0.85); });
        if (!blob) throw new Error("Não consegui preparar a foto.");
        if (DB) await DB.putProfilePhoto(blob);
        definirFotoLocal(blob);
        var antigo = conta().fotoDriveId || "";
        var foiDrive = false;
        var querDrive = $("#editor-drive") && $("#editor-drive").checked;
        if (querDrive && Drive && Drive.conectado() && Drive.config().folderId) {
          try {
            var res = await Drive.enviarFotoPerfil(blob);
            settings.conta = Object.assign({}, conta(), { fotoOrigem: "drive", fotoDriveId: res.fileId, fotoForma: estado.forma });
            foiDrive = true;
            if (antigo && antigo !== res.fileId) {
              var okAntigo = await Drive.apagarArquivo(antigo).catch(function () { return false; });
              if (!okAntigo) settings.conta = Object.assign({}, conta(), { fotoDrivePendente: antigo });
            }
          } catch (errDrive) { /* fica local, com opção de enviar depois */ }
        }
        if (!foiDrive) settings.conta = Object.assign({}, conta(), { fotoOrigem: "local", fotoDriveId: antigo || "", fotoDrivePendente: pendentePreservado(antigo || ""), fotoForma: estado.forma });
        try { await salvarDadosPerfil(); } catch (err) { salvarSettings(); }
        fecharDialogo();
        atualizarAvatar();
        toast(foiDrive ? "Foto atualizada e guardada na pasta do seu Drive."
                       : "Foto atualizada e guardada neste aparelho.");
        if (vista === "perfil") renderPerfil($("#conteudo"));
      } catch (err) {
        btn.disabled = false;
        btn.innerHTML = icone("check") + " Usar esta foto";
        toast(erroAmigavel(err, "Não consegui guardar essa foto. Tente outra imagem."));
      }
    });
  }

  function renderPwaAjustes(){
    var el=$("#pwa-ajustes"); if(!el||!window.AudiolivrosPWA)return;
    if(AudiolivrosPWA.installed()){el.innerHTML='<p class="sub">Aplicativo instalado neste aparelho. Ele abre e ouve os livros já importados mesmo sem internet.</p>';return;}
    var ios=/iphone|ipad|ipod/i.test(navigator.userAgent);
    el.innerHTML='<p class="sub">Instale para abrir pela tela inicial e ouvir os livros já importados mesmo sem internet.</p>'+
      (AudiolivrosPWA.canInstall()?'<div class="acoes-linha"><button type="button" class="btn btn-primario" id="btn-instalar-pwa">'+icone("smartphone")+' Instalar o Audiolivros</button></div>'
      :ios?'<p class="aviso">'+icone("info")+'No iPhone/iPad: toque em Compartilhar e depois em “Adicionar à Tela de Início”.</p>'
      :'<p class="aviso">'+icone("info")+'Se o botão de instalar não aparecer, abra o menu do navegador e escolha “Instalar aplicativo” ou “Adicionar à tela inicial”.</p>');
    var b=$("#btn-instalar-pwa"); if(b)b.addEventListener("click",async function(){await AudiolivrosPWA.install();renderPwaAjustes();});
  }
  async function renderAjustes(main) {
    var c = conta();
    var totalMarcadores = 0;
    // estatísticas discretas: só contagens locais
    var concluidos = livros.filter(function (l) { return statusLivro(l) === "concluido"; }).length;
    var ouvindo = livros.filter(function (l) { return statusLivro(l) === "ouvindo"; }).length;
    var totalCapitulos = livros.reduce(function (s, l) { return s + (l.totalCapitulos || 0); }, 0);

    main.innerHTML =
      '<div class="cabecalho-pagina"><h1>Ajustes</h1><p>Tudo aplicado na hora e guardado neste navegador.</p></div>' +
      '<div class="ajustes-grade">' +

      secaoAjustes("Aparência", "dark_mode",
        linhaSelect("tema", "Tema", "Claro, escuro ou o do aparelho.",
          [["SISTEMA", "Do aparelho"], ["CLARO", "Claro"], ["ESCURO", "Escuro"]]) +
        linhaInterruptor("corDaCapa", "Cor da capa no site todo",
          "Enquanto um livro toca, o site inteiro muda para a cor da capa. Parou, volta ao índigo/violeta.") +
        linhaInterruptor("capaTelaCheia", "Capa em tela cheia no player",
          "A capa vira o fundo do player, com desfoque e véu de contraste.") +
        linhaSlider("desfoque", "Desfoque da capa", "Quanto desfocar o fundo do player.", 0, 1, 0.01, "porcento01") +
        linhaSelect("tamanhoCards", "Tamanho dos cards", "",
          [[0, "Compacto"], [1, "Normal"], [2, "Grande"]]) +
        linhaSlider("fonte", "Tamanho da fonte", "Escala do texto da interface.", 0.85, 1.3, 0.05, "porcento01") +
        linhaInterruptor("animacoes", "Animações expressivas", "Quique nos botões, entrada das listas, do player e dos avisos. Desligado, tudo aparece sem animação.")) +

      secaoAjustes("Player", "play_arrow",
        linhaSlider("passoVoltar", "Passo para voltar", "Segundos do botão de voltar (número aparece no botão).", 5, 60, 5, "segundos") +
        linhaSlider("passoAvancar", "Passo para avançar", "Segundos do botão de avançar.", 5, 60, 5, "segundos") +
        linhaSelect("velocidadePadrao", "Velocidade padrão", "Para livros novos e sem velocidade própria.",
          [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2].map(function (v) {
            return [v, String(v).replace(".", ",") + "×"];
          })) +
        linhaSelect("sonoPadrao", "Timer de sono padrão", "Aplicado ao começar a ouvir.",
          [[0, "Desligado"], [5, "5 min"], [10, "10 min"], [15, "15 min"], [30, "30 min"], [45, "45 min"], [60, "60 min"], [-1, "Fim do capítulo"]]) +
        linhaInterruptor("sonoFade", "Fade no timer de sono", "O volume baixa aos poucos antes de pausar.") +
        linhaInterruptor("retomarAoAbrir", "Retomar de onde parou", "Voltar à frase exata ao abrir o livro de novo.") +
        linhaInterruptor("modoCarro", "Modo carro", "Botões gigantes no player, para tocar sem olhar.")) +

      secaoAjustes("Voz", "record_voice_over",
        '<div class="linha-config"><div class="texto"><div class="rotulo">Voz da narração</div>' +
        '<div class="descricao" id="ajuste-voz-atual">Voz leve do navegador.</div></div>' +
        '<button type="button" class="btn btn-tonal" data-nav="vozes">Escolher</button></div>' +
        linhaSlider("tomVoz", "Tom da voz", "Mais grave ou mais agudo.", 0.5, 1.5, 0.05, "vezes") +
        linhaSlider("ritmoVoz", "Ritmo da voz", "Velocidade base da fala (soma com a do player).", 0.5, 1.5, 0.05, "vezes") +
        linhaInterruptor("vozOnlinePermitida", "Permitir voz online",
          "Envia o texto narrado ao fornecedor da voz quando a voz é online. " +
          "Desligado (padrão), só voz local do aparelho — o texto não sai daqui.") +
        linhaInterruptor("processamentoRapidoOnline", "Processamento rápido online",
          "Vozes Francisca/Antônio processadas no servidor, com cache do capítulo " +
          "neste aparelho. O texto narrado vai ao servidor; desligado, nada sai daqui.") +
        '<p class="aviso">' + icone("info") +
        "O catálogo na tela de Vozes tem 14 vozes com filtro: Dora Clara é a padrão e, com Alex e as outras leves, baixa e roda no aparelho; " +
        "Cadu, Faber, Jeff Leve e Edresson Direto baixam uma a uma; as expressivas narram no mesmo motor da Dora e entram na seleção do player. " +
        "“Minha voz”, com a sua própria voz autorizada, é um recurso futuro.</p>") +

      secaoAjustes("Biblioteca", "library_books",
        [["mostrarContinuar", "Prateleira “Continuar ouvindo”"], ["mostrarQuero", "Prateleira “Quero ouvir”"],
         ["mostrarRecentes", "Prateleira “Recentes”"], ["mostrarSeries", "Prateleiras de séries"],
         ["mostrarColecoes", "Prateleiras de coleções"], ["mostrarSoTexto", "Prateleira “Só texto”"]]
        .map(function (p) {
          return '<div class="linha-config"><div class="texto"><div class="rotulo">' + p[1] + "</div></div>" +
            '<button type="button" class="interruptor" role="switch" aria-checked="' + (settings[p[0]] !== false) +
            '" aria-label="' + p[1] + '" data-setting-switch="' + p[0] + '"></button></div>';
        }).join("") +
        linhaSelect("ordenacao", "Ordenação", "Ordem dos livros nas prateleiras e na busca.",
          [["RECENTES", "Mais recentes"], ["TITULO", "Título (A–Z)"], ["AUTOR", "Autor (A–Z)"], ["PROGRESSO", "Progresso"]]) +
        linhaInterruptor("mostrarProgresso", "Mostrar progresso", "Barra de progresso nos cards.") +
        linhaInterruptor("mostrarRestante", "Mostrar tempo restante", "“Faltam 2h 15min” nos cards.")) +

      secaoAjustes("Geração e download", "storage",
        linhaSlider("capitulosFrente", "Capítulos à frente", "Quantos capítulos preparar além do atual (geração por demanda).", 0, 10, 1, "numero") +
        linhaInterruptor("metadadosSoWifi", "Buscar capa e dados só no Wi-Fi",
          "Quando o navegador informa que a conexão é de celular, a busca de capa/dados espera. " +
          "Muitos navegadores não informam o tipo de conexão; nesses casos não dá " +
          "para distinguir Wi-Fi de celular e a busca pode acontecer.") +
        '<p class="aviso">' + icone("cloud_off") +
        "Backup opcional no Google Drive (só o livro) fica na seção Backup abaixo.</p>") +

      secaoAjustes("Leitura acompanhada", "menu_book",
        linhaInterruptor("destaqueFrase", "Destacar a frase atual", "A frase narrada fica destacada e a tela rola junto.") +
        linhaSlider("fonteLeitura", "Tamanho da leitura", "Tamanho do texto acompanhado.", 14, 24, 1, "px") +
        linhaInterruptor("sepia", "Fundo sépia", "Papel amarelado no texto acompanhado.")) +

      secaoAjustes("Acessibilidade", "touch_app",
        linhaInterruptor("alvosGrandes", "Botões maiores", "Alvos de toque ampliados em todo o site.") +
        linhaInterruptor("altoContraste", "Alto contraste", "Texto e bordas mais fortes.") +
        linhaInterruptor("reduzirAnimacoes", "Reduzir animações", "Desliga quiques e transições.")) +

      secaoAjustes("Backup no Google Drive (opcional)", "cloud_upload",
        '<div id="drive-ajustes">' + htmlDriveAjustes() + "</div>") +

      secaoAjustes("Backup em arquivo", "backup",
        '<p class="sub">Exporte a biblioteca (livros, capítulos, marcadores e ajustes — sem os dados da conta) num arquivo JSON e importe de volta quando quiser.</p>' +
        '<p class="aviso">' + icone("warning") +
        "O backup contém o texto completo dos seus livros, sem criptografia — guarde o arquivo num lugar seguro. " +
        "Importar restaura os ajustes (mantendo a conta atual) e adiciona os livros: importar o mesmo backup " +
        "de novo duplica os livros. As estatísticas mesclam pelo maior valor de cada dia, sem dobrar.</p>" +
        '<div class="acoes-linha">' +
        '<button type="button" class="btn btn-tonal" id="btn-exportar">' + icone("download") + " Exportar backup</button>" +
        '<button type="button" class="btn btn-tonal" id="btn-importar-backup">' + icone("restore") + " Importar backup</button></div>") +

      secaoAjustes("Aplicativo", "smartphone",
        '<div id="pwa-ajustes"></div>') +

      secaoAjustes("Sobre", "info",
        '<p class="sub">Audiolivros — sua biblioteca pessoal e privada. ' +
        "Importe EPUB, PDF, TXT, MD ou HTML, confirme capa e dados antes de salvar e ouça com as vozes " +
        "neurais no aparelho ou com a voz do navegador. A conta registra as estatísticas; " +
        "backup no Drive é opcional e salva só o livro.</p>" +
        '<p class="sub">Ao importar, só título, autor ou ISBN são usados na busca automática ' +
        "de capa e dados do livro — e você confirma tudo antes de salvar.</p>" +
        '<p class="sub">Privacidade: livros e ajustes ficam neste navegador. ' +
        "A voz padrão é local; voz online só com a sua permissão (pode enviar o texto narrado ao fornecedor).</p>") +
      "</div>";

    // ligações
    $$("[data-setting-switch]", main).forEach(function (b) {
      b.addEventListener("click", function () {
        var chave = b.dataset.settingSwitch;
        var novo = !settings[chave];
        b.setAttribute("aria-checked", String(novo));
        definirSetting(chave, novo);
        if (chave === "vozOnlinePermitida" || chave === "processamentoRapidoOnline") {
          vozesCache = null;
          aplicarConsentimentoVoz(chave);
        }
        if (chave === "corDaCapa" && novo && Player && Player.state && Player.state.tocando)
          aplicarCorCapa(Player.state.capaUrl);
      });
    });
    $$("[data-setting-select]", main).forEach(function (s) {
      s.addEventListener("change", function () {
        var chave = s.dataset.settingSelect;
        var valor = s.value;
        if (chave === "velocidadePadrao" || chave === "sonoPadrao" || chave === "tamanhoCards") valor = Number(valor);
        definirSetting(chave, valor);
        if (chave === "sonoPadrao" && Player) Player.setSleep(valor === 0 ? null : valor);
      });
    });
    $$("[data-setting-slider]", main).forEach(function (r) {
      r.addEventListener("input", function () {
        var chave = r.dataset.settingSlider, valor = Number(r.value);
        var rotulo = $('[data-valor-de="' + chave + '"]', main);
        if (rotulo) rotulo.textContent = formatarValor(valor, r.dataset.formato);
        definirSetting(chave, valor);
        if (chave === "desfoque") sincronizarDesfoquePlayer();
      });
      r.addEventListener("change", function () {
        if (r.dataset.settingSlider === "ritmoVoz" ||
            r.dataset.settingSlider === "tomVoz") aplicarRitmoAgora();
      });
    });
    ligarDriveAjustes(main);
    renderPwaAjustes();
    if(window.AudiolivrosPWA&&!window.__pwaListener){window.__pwaListener=1;AudiolivrosPWA.onChange(renderPwaAjustes);}
    $("#btn-exportar").addEventListener("click", exportarBackup);
    $("#btn-importar-backup").addEventListener("click", function () { $("#input-backup").click(); });
    obterVozes().then(function (vozes) {
      var el = $("#ajuste-voz-atual");
      if (!el) return;
      var v = vozes.filter(function (x) { return String(vozId(x)) === String(settings.vozPadrao || ""); })[0];
      el.textContent = v
        ? vozNome(v) + " · " + (v.tipo === "neural" ? "Neural, no aparelho"
            : v.online ? "Online" : v.local ? "Local" : "Indisponível")
        : "Dora Clara (padrão) — baixe em Vozes para ela narrar neste aparelho.";
    });
  }
  async function exportarBackup() {
    try {
      var json = await DB.exportJson();
      var texto = typeof json === "string" ? json : JSON.stringify(json, null, 2);
      var blob = new Blob([texto], { type: "application/json" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "audiolivros-backup-" + new Date().toISOString().slice(0, 10) + ".json";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
      toast("Backup exportado.");
    } catch (e) { toast("Não consegui exportar o backup."); }
  }
  async function importarBackup(file) {
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) {
      toast("Arquivo de backup grande demais (limite de 100 MB).");
      return;
    }
    // Valida antes de pedir confirmacao: arquivo que nao e backup
    // avisa na hora, sem dialogo de "importar?" para depois falhar.
    var json = null;
    try { json = JSON.parse(await file.text()); } catch (e) { json = null; }
    if (!json || !Array.isArray(json.livros)) {
      toast("Arquivo de backup inválido.");
      return;
    }
    abrirDialogo("<h2>Importar backup?</h2>" +
      "<p>" + (json.livros.length === 1 ? "1 livro do arquivo será <b>adicionado</b>"
        : json.livros.length + " livros do arquivo serão <b>adicionados</b>") +
      " à biblioteca — importar o mesmo backup " +
      "de novo duplica os livros. Os ajustes do backup são restaurados (a conta atual é mantida) " +
      "e as estatísticas mesclam pelo maior valor de cada dia.</p>" +
      "<p>O arquivo de backup contém o texto completo dos livros, sem criptografia. " +
      "Permissões de voz online não vêm do backup: continuam como estão neste aparelho.</p>" +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Cancelar</button>' +
      '<button type="button" class="btn btn-primario" id="dlg-importar-backup">' +
      icone("restore") + " Importar</button></div>");
    $("#dlg-importar-backup").addEventListener("click", async function () {
      fecharDialogo();
      try {
        var qtd = await DB.importJson(json);
        carregarSettings(); aplicarSettings(); atualizarAvatar();
        vozesCache = null;
        await recarregarLivros();
        toast("Backup importado: " + qtd + (qtd === 1 ? " livro adicionado." : " livros adicionados."));
        navegar("biblioteca");
      } catch (e) { toast("Arquivo de backup inválido."); }
    });
  }

  /* ---------------- diálogo genérico ---------------- */
  function abrirDialogo(html, classe) {
    var d = $("#dialogo");
    d.className = "dialogo" + (classe ? " " + classe : "");
    $("#dialogo-corpo").innerHTML = html;
    var titulo = $("#dialogo-corpo h2");
    if (titulo) titulo.id = "dialogo-titulo";
    d.setAttribute("aria-labelledby", titulo ? "dialogo-titulo" : "");
    if (!titulo) d.removeAttribute("aria-labelledby");
    $$("[data-fechar]", d).forEach(function (b) {
      b.addEventListener("click", fecharDialogo);
    });
    if (!d.open) d.showModal();
  }
  // Diálogo com Promise: Esc/fechar resolve como cancelamento,
  // nunca deixa o fluxo pendente.
  function dialogoEscolha(html, botoes) {
    return new Promise(function (resolve) {
      var resolvido = false;
      function fim(valor) {
        if (resolvido) return;
        resolvido = true;
        fecharDialogo();
        resolve(valor);
      }
      abrirDialogo(html);
      var d = $("#dialogo");
      d.addEventListener("close", function aoFechar() {
        d.removeEventListener("close", aoFechar);
        fim("cancelar");
      });
      botoes.forEach(function (b) {
        var el = $(b[0]);
        if (el) el.addEventListener("click", function () { fim(b[1]); });
      });
    });
  }
  function fecharDialogo() {
    var d = $("#dialogo");
    if (d.open) d.close();
  }

  /* ---------------- preparação visível (loading) ----------------
     Preparar capítulo/livro/janela com progresso real na tela:
     modal com %, trechos/frases, ETA pelo ritmo medido, pausar/
     continuar/cancelar, ouvir parcial pronto ou aguardar aqui, e
     pílula em fundo quando minimizado (inclusive após reload,
     pelo checkpoint do Player). Um job por vez. */
  var prepModalAberto = false;
  var prepModo = "opcoes"; // opcoes | progresso
  var prepLivro = null;
  var prepEscopo = "capitulo";
  var prepEstimativas = {};
  var prepPedido = 0;
  var prepAguardando = false;
  var prepAcoesAssinatura = "";
  var prepUltimoJobStatus = "";
  var prepPillOcultaId = "";
  var prepPillAssinatura = "";
  var prepDinamicoHtml = "";
  function snapPre(st) {
    return (st && st.preGeracao) ||
      (Player && Player.estadoPreGeracao ? Player.estadoPreGeracao() : null);
  }
  function prepAtiva(snap) {
    return !!snap && ["preparando", "conferindo", "gerando", "pausado",
      "interrompido", "cancelando"].indexOf(snap.status) >= 0;
  }
  function rotuloEscopoPre(snapOuEscopo, capitulo) {
    var escopo = typeof snapOuEscopo === "string" ? snapOuEscopo
      : snapOuEscopo && snapOuEscopo.escopo;
    var cap = typeof capitulo === "number" ? capitulo
      : snapOuEscopo && typeof snapOuEscopo.capitulo === "number"
        ? snapOuEscopo.capitulo : 0;
    if (escopo === "livro") return "Livro inteiro";
    if (escopo === "janela") return "Janela de 4 min";
    return "Capítulo " + (cap + 1);
  }
  function fmtEtaPre(segundos) {
    if (segundos == null || !isFinite(segundos)) {
      return "calculando pelo ritmo medido…";
    }
    segundos = Math.max(0, Math.round(segundos));
    if (segundos < 60) return "≈ " + segundos + "s";
    if (segundos < 3600) {
      var m = Math.floor(segundos / 60), s = segundos % 60;
      return "≈ " + m + "min" + (s ? " " + String(s).padStart(2, "0") + "s" : "");
    }
    var h = Math.floor(segundos / 3600), mm = Math.round((segundos % 3600) / 60);
    return "≈ " + h + "h" + (mm ? " " + String(mm).padStart(2, "0") + "min" : "");
  }
  function fmtSegundosPre(segundos) {
    segundos = Math.max(0, Math.round(segundos || 0));
    if (segundos < 60) return segundos + "s";
    return fmtDuracao(segundos / 60);
  }
  function textoStatusPre(snap) {
    if (!snap) return "";
    if (snap.status === "preparando") return "Preparando a lista de trechos…";
    if (snap.status === "conferindo") {
      return "Conferindo o que já está guardado neste aparelho…";
    }
    if (snap.status === "gerando") {
      return snap.online
        ? "Gerando na nuvem rápida e guardando aqui…"
        : "Gerando neste aparelho com " + snap.vozNome + "…";
    }
    if (snap.status === "pausado") {
      return snap.emVoo
        ? "Pausado — terminando o trecho atual para guardar."
        : "Pausado. O que já foi gerado ficou guardado.";
    }
    if (snap.status === "interrompido") {
      return "Preparação interrompida (a página fechou/recarregou). " +
        "Continuar pula o que já está guardado.";
    }
    if (snap.status === "cancelando") return "Cancelando…";
    if (snap.status === "cancelado") {
      return "Cancelado em " + snap.percentual +
        "% — o que já foi gerado ficou guardado.";
    }
    if (snap.status === "erro") return snap.erro || "A preparação falhou.";
    if (snap.status === "pronto") {
      return "Pronto: ouvir agora toca do arquivo guardado, sem " +
        "sintetizar na hora neste escopo.";
    }
    return "";
  }
  function htmlProgressoPre(snap) {
    if (!snap) return "<p>Sem preparação agora.</p>";
    var rodando = ["preparando", "conferindo", "gerando", "cancelando"]
      .indexOf(snap.status) >= 0;
    var ritmo = snap.ritmoCharsPorSegundo
      ? (snap.ritmoCharsPorSegundo / 14).toFixed(1).replace(".", ",") +
        "× o tempo real"
      : "medindo…";
    var espacoLinha = snap.bytesNovosEstimados || snap.bytesEstimados
      ? '<p class="prep-nota">' + icone("storage") +
        " Espaço novo estimado: <b>" +
        fmtMB(snap.bytesNovosEstimados || snap.bytesEstimados) +
        "</b> em " + esc(snap.formato || "áudio") +
        (snap.emPartes
          ? " · preparando em partes retomáveis: ouça o parcial " +
            "pronto e continue quando liberar espaço"
          : "") +
        (snap.espacoBytes
          ? " · cache usa " + fmtMB(snap.espacoBytes) + " de " +
            fmtMB(snap.tetoBytes) +
            "; na limpeza automática saem primeiro os áudios menos " +
            "usados, nunca o capítulo atual nem o marcado para manter"
          : "") + ".</p>"
      : "";
    return '<div class="prep-cabeca">' +
      (rodando ? '<span class="prep-spinner" aria-hidden="true"></span>'
        : icone(snap.status === "pronto" ? "cloud_done"
          : snap.status === "erro" ? "warning" : "download")) +
      '<div><p class="prep-percentual">' + snap.percentual + "%</p>" +
      '<p class="prep-status" role="status">' +
      esc(textoStatusPre(snap)) + "</p></div></div>" +
      '<div class="barra-progresso prep-barra" role="progressbar" ' +
      'aria-valuenow="' + snap.percentual + '" aria-valuemin="0" ' +
      'aria-valuemax="100" aria-label="Progresso da preparação">' +
      '<i style="width:' + snap.percentual + '%"></i></div>' +
      '<div class="prep-grade">' +
      "<span>Trechos<b>" + snap.feitosPedacos + " de " +
      snap.totalPedacos + "</b></span>" +
      "<span>Frases<b>" + snap.feitosFrases + " de " +
      snap.totalFrases + "</b></span>" +
      "<span>Faltam<b>" +
      (snap.status === "pronto" ? "pronto" : fmtEtaPre(snap.etaSegundos)) +
      "</b></span>" +
      "<span>Já pronto p/ ouvir<b>" +
      fmtSegundosPre(snap.segundosProntos) + " de áudio</b></span>" +
      "<span>Já guardado (pulado)<b>" + snap.cacheHits +
      " trechos</b></span>" +
      "<span>Gerado agora<b>" + snap.gerados + " trechos</b></span>" +
      "<span>Ritmo medido<b>" + esc(ritmo) + "</b></span>" +
      "<span>Tempo de preparo<b>" +
      fmtSegundosPre(snap.decorridoSegundos) + "</b></span></div>" +
      '<p class="prep-nota">' + icone("graphic_eq") + " Voz: <b>" +
      esc(snap.vozNome || "") + "</b>" +
      (snap.online ? " (nuvem rápida, com seu consentimento)"
        : " (neste aparelho; o texto não sai daqui)") +
      (snap.atual && snap.atual.capituloTitulo
        ? " · agora em “" + esc(snap.atual.capituloTitulo) + "”" : "") +
      ".</p>" + espacoLinha +
      (snap.prontoParcial && snap.status !== "pronto"
        ? '<p class="prep-nota prep-parcial">' + icone("headphones") +
          " Já dá para ouvir o parcial pronto (" +
          fmtSegundosPre(snap.segundosProntos) +
          ") enquanto o resto continua preparando em fundo.</p>"
        : "");
  }
  function ouvirPreparacao(snap) {
    snap = snap || snapPre(estadoPlayer());
    if (!snap) return;
    var livro = livroPorId(snap.livroId) || prepLivro;
    if (!livro || String(livro.id) !== String(snap.livroId)) {
      toast("Este livro não está mais na biblioteca.");
      return;
    }
    fecharDialogo();
    var st = estadoPlayer();
    if (st.bookId != null && String(st.bookId) === String(livro.id)) {
      if (!st.tocando) Player.toggle();
      abrirPlayer();
      return;
    }
    var pos = posicaoLivro(livro);
    var cap = snap.escopo === "janela" ? snap.capitulo : pos.capitulo;
    var fra = snap.escopo === "janela" ? (snap.frase || 0) : pos.frase;
    tocarLivro(livro, cap, fra);
  }
  function acoesProgressoPre(snap) {
    if (!snap) return "";
    var ouvirRotulo = snap.status === "pronto"
      ? "Ouvir agora — sem espera"
      : snap.prontoParcial
        ? "Ouvir parcial pronto (" +
          fmtSegundosPre(snap.segundosProntos) + ")"
        : "Ouvir agora";
    var ouvir = '<button type="button" class="btn btn-primario" ' +
      'id="prep-ouvir">' + icone("play_arrow", "fill") + " " +
      ouvirRotulo + "</button>";
    var manter = '<button type="button" class="btn btn-tonal" ' +
      'id="prep-manter" aria-pressed="' + !!snap.marcado + '">' +
      icone(snap.marcado ? "check" : "bookmark") +
      (snap.marcado ? " Mantido neste aparelho"
        : " Manter neste aparelho") + "</button>";
    if (snap.status === "gerando" || snap.status === "conferindo" ||
        snap.status === "preparando" || snap.status === "cancelando") {
      return ouvir +
        '<button type="button" class="btn btn-tonal" id="prep-aguardar">' +
        icone("schedule") +
        (prepAguardando ? " Aguardando aqui…" : " Aguardar aqui") +
        "</button>" +
        '<button type="button" class="btn btn-tonal" id="prep-pausar">' +
        icone("pause") + " Pausar</button>" +
        '<button type="button" class="btn btn-texto" id="prep-minimizar">' +
        "Minimizar</button>" +
        '<button type="button" class="btn btn-texto" id="prep-cancelar">' +
        "Cancelar preparação</button>" + manter;
    }
    if (snap.status === "pausado" || snap.status === "interrompido") {
      return '<button type="button" class="btn btn-primario" ' +
        'id="prep-continuar">' + icone("play_arrow", "fill") +
        " Continuar preparação</button>" + ouvir +
        '<button type="button" class="btn btn-texto" id="prep-minimizar">' +
        "Minimizar</button>" +
        '<button type="button" class="btn btn-texto" id="prep-cancelar">' +
        "Cancelar</button>" + manter;
    }
    if (snap.status === "cancelado" || snap.status === "erro") {
      return '<button type="button" class="btn btn-primario" ' +
        'id="prep-continuar">' + icone("restart_alt") +
        " Continuar de onde parou</button>" + ouvir +
        '<button type="button" class="btn btn-tonal" id="prep-outro">' +
        "Preparar outro escopo</button>" +
        '<button type="button" class="btn btn-texto" id="prep-descartar">' +
        "Descartar</button>";
    }
    return ouvir + manter +
      '<button type="button" class="btn btn-texto" id="prep-fechar">' +
      "Fechar</button>";
  }
  function ligarAcoesProgressoPre(snap) {
    var ligar = function (id, fn) {
      var el = $(id);
      if (el) el.addEventListener("click", fn);
    };
    ligar("#prep-ouvir", function () { ouvirPreparacao(snapPre(estadoPlayer())); });
    ligar("#prep-aguardar", function () {
      prepAguardando = true;
      prepAcoesAssinatura = "";
      atualizarModalPreparacao(snapPre(estadoPlayer()), true);
      toast("Aguardando aqui. Aviso quando ficar pronto.");
    });
    ligar("#prep-pausar", function () {
      if (Player.pausarPreGeracao) Player.pausarPreGeracao();
    });
    ligar("#prep-continuar", function () {
      prepAguardando = false;
      Player.continuarPreGeracao().catch(function (e) {
        toast(erroAmigavel(e, "Não consegui continuar a preparação."));
      });
    });
    ligar("#prep-cancelar", function () {
      if (Player.cancelarPreGeracao) Player.cancelarPreGeracao();
    });
    ligar("#prep-minimizar", function () { fecharDialogo(); });
    ligar("#prep-fechar", function () { fecharDialogo(); });
    ligar("#prep-descartar", function () {
      if (Player.descartarPreGeracao) Player.descartarPreGeracao();
      fecharDialogo();
    });
    ligar("#prep-outro", function () {
      if (Player.descartarPreGeracao) Player.descartarPreGeracao();
      var livro = livroPorId(snap.livroId) || prepLivro;
      if (livro) abrirPreparacao(livro, prepEscopo, true);
    });
    ligar("#prep-manter", function () {
      var atual = snapPre(estadoPlayer());
      if (!atual || !Player.marcarAudioCache) return;
      Player.marcarAudioCache(atual.livroId,
        atual.escopo === "capitulo" ? atual.capitulo : null,
        !atual.marcado).then(function () {
        toast(!atual.marcado
          ? "Marcado para manter: sai por último na limpeza automática."
          : "Sem marca de manter: volta à limpeza automática normal.");
        prepAcoesAssinatura = "";
        atualizarModalPreparacao(snapPre(estadoPlayer()), true);
      });
    });
  }
  function atualizarModalPreparacao(snap, forcar) {
    if (!prepModalAberto || prepModo !== "progresso") return;
    var dinamico = $("#prep-dinamico");
    if (!dinamico) return;
    var htmlNovo = htmlProgressoPre(snap);
    if (forcar || htmlNovo !== prepDinamicoHtml) {
      prepDinamicoHtml = htmlNovo;
      dinamico.innerHTML = htmlNovo;
    }
    var assinatura = [snap && snap.status, snap && snap.prontoParcial,
      snap && snap.marcado, prepAguardando].join("|");
    if (forcar || assinatura !== prepAcoesAssinatura) {
      prepAcoesAssinatura = assinatura;
      var acoes = $("#prep-acoes");
      if (acoes) {
        acoes.innerHTML = acoesProgressoPre(snap);
        ligarAcoesProgressoPre(snap);
      }
    }
  }
  function htmlOpcaoPre(escopo, titulo, descricao) {
    var est = prepEstimativas[escopo];
    var detalhe;
    if (!est) detalhe = "Calculando trechos, espaço e o que já está guardado…";
    else if (est.erro) detalhe = est.erro;
    else if (!est.totalPedacos) detalhe = "Sem texto neste escopo.";
    else if (!est.faltamPedacos) {
      detalhe = "Já está pronto: " + est.totalPedacos +
        " trechos guardados, ouvir sem espera.";
    } else {
      detalhe = est.faltamPedacos + " de " + est.totalPedacos +
        " trechos para gerar · " + est.totalFrases + " frases · ≈ " +
        fmtMB(est.bytesNovosEstimados) + " novos" +
        (est.jaGuardadosPedacos
          ? " · " + est.jaGuardadosPedacos + " já guardados (pulam)"
          : "") +
        (est.cabe ? "" : " · prepara em partes retomáveis");
    }
    return '<button type="button" class="prep-opcao' +
      (prepEscopo === escopo ? " escolhida" : "") +
      '" data-prep-escopo="' + escopo + '" aria-pressed="' +
      (prepEscopo === escopo) + '"><b>' + esc(titulo) + "</b><span>" +
      esc(descricao) + '</span><small data-prep-est="' + escopo + '">' +
      esc(detalhe) + "</small></button>";
  }
  function renderOpcoesPre(preservarEstado) {
    var dinamico = $("#prep-dinamico");
    if (!dinamico || !prepLivro) return;
    prepDinamicoHtml = "";
    /* Estimativa chegando não pode desfazer o checkbox nem roubar
       o foco de quem já está interagindo com as opções. Trocar de
       escopo, ao contrário, volta ao padrão do escopo. */
    var manterAntes = preservarEstado
      ? $("#prep-manter-check", dinamico) : null;
    var manterChecked = manterAntes ? manterAntes.checked : null;
    var focoAntes = preservarEstado ? document.activeElement : null;
    var focoEscopo = focoAntes && focoAntes.dataset
      ? focoAntes.dataset.prepEscopo : null;
    var focoManter = !!(focoAntes && focoAntes.id === "prep-manter-check");
    var pos = posicaoPreparacao(prepLivro);
    var est = prepEstimativas[prepEscopo];
    var vozLinha = est
      ? '<p class="prep-nota">' + icone("graphic_eq") + " Voz escolhida: <b>" +
        esc(est.vozNome) + "</b>" +
        (est.online ? " (nuvem rápida, em paralelo)"
          : " (neste aparelho)") +
        (est.pronta ? "" : " — " + esc(est.motivo)) + "</p>" +
        (est.avisoTermico
          ? '<p class="prep-nota">' + icone("warning") + " " +
            esc(est.avisoTermico) + "</p>" : "") +
        '<p class="prep-nota">' + icone("storage") + " Cache: " +
        fmtMB(est.espacoBytes) + " usados de " + fmtMB(est.tetoBytes) +
        " · este escopo em " + esc(est.formato || "áudio") + " ≈ " +
        fmtMB(est.bytesEstimados) +
        (est.cabe ? "" : " · maior que o espaço livre agora: " +
          "prepara em partes retomáveis, sem bloquear") +
        (est.quotaBytes ? " · quota do aparelho ≈ " +
          fmtMB(est.quotaBytes) : "") + ".</p>"
      : '<p class="prep-nota">Calculando com a voz escolhida…</p>';
    dinamico.innerHTML =
      '<p class="prep-status">Gero o áudio agora e guardo neste ' +
      "aparelho. Depois é só tocar o arquivo, sem sintetizar na " +
      "hora. Dá para ouvir o parcial pronto e o resto continua " +
      "em fundo.</p>" +
      '<div class="prep-opcoes" role="group" aria-label="O que preparar">' +
      htmlOpcaoPre("janela", "Janela de 4 min",
        "Os próximos minutos a partir de onde você está; libera " +
        "ouvir parcial com 30s prontos.") +
      htmlOpcaoPre("capitulo", "Capítulo " + (pos.capitulo + 1),
        "O capítulo atual inteiro, pronto para ouvir sem espera.") +
      htmlOpcaoPre("livro", "Livro inteiro",
        "Todos os capítulos. Leva mais tempo e espaço; melhor na tomada.") +
      "</div>" + vozLinha +
      '<label class="prep-manter-linha"><input type="checkbox" ' +
      'id="prep-manter-check"' +
      ((manterChecked != null ? manterChecked
        : prepEscopo !== "janela") ? " checked" : "") +
      "> Manter neste aparelho (sai por último na limpeza " +
      "automática do cache)</label>";
    $$("[data-prep-escopo]", dinamico).forEach(function (b) {
      b.addEventListener("click", function () {
        prepEscopo = b.dataset.prepEscopo;
        renderOpcoesPre();
        var novo = $('[data-prep-escopo="' + prepEscopo + '"]', dinamico);
        if (novo) novo.focus();
      });
    });
    if (focoEscopo) {
      var focoNovo = $('[data-prep-escopo="' + focoEscopo + '"]', dinamico);
      if (focoNovo) focoNovo.focus();
    } else if (focoManter) {
      var manterNovo = $("#prep-manter-check", dinamico);
      if (manterNovo) manterNovo.focus();
    }
    var acoes = $("#prep-acoes");
    if (!acoes) return;
    var podeComecar = !!est && est.pronta &&
      est.faltamPedacos > 0;
    var jaPronto = !!est && est.totalPedacos > 0 && !est.faltamPedacos;
    acoes.innerHTML =
      (jaPronto
        ? '<button type="button" class="btn btn-primario" id="prep-ouvir-ja">' +
          icone("play_arrow", "fill") + " Ouvir agora — já está pronto</button>"
        : '<button type="button" class="btn btn-primario" id="prep-comecar"' +
          (podeComecar ? "" : " disabled") + ">" + icone("download") +
          " Preparar " +
          esc(rotuloEscopoPre(prepEscopo, pos.capitulo).toLowerCase()) +
          "</button>") +
      (est && !est.pronta
        ? '<button type="button" class="btn btn-tonal" id="prep-vozes">' +
          "Abrir Vozes</button>" : "") +
      '<button type="button" class="btn btn-texto" id="prep-fechar">' +
      "Agora não</button>";
    var comecar = $("#prep-comecar");
    if (comecar) comecar.addEventListener("click", comecarPreparacao);
    var ouvirJa = $("#prep-ouvir-ja");
    if (ouvirJa) ouvirJa.addEventListener("click", function () {
      ouvirPreparacao({ livroId: prepLivro.id, escopo: prepEscopo,
        capitulo: pos.capitulo, frase: pos.frase });
    });
    var vozes = $("#prep-vozes");
    if (vozes) vozes.addEventListener("click", function () {
      fecharDialogo();
      if (playerAberto) fecharPlayer();
      navegar("vozes");
    });
    var fechar = $("#prep-fechar");
    if (fechar) fechar.addEventListener("click", fecharDialogo);
  }
  function posicaoPreparacao(livro) {
    var st = estadoPlayer();
    if (livro && st.bookId != null &&
        String(st.bookId) === String(livro.id)) {
      return { capitulo: st.capitulo || 0, frase: st.frase || 0 };
    }
    return posicaoLivro(livro);
  }
  function comecarPreparacao() {
    if (!prepLivro || !Player.preGerar) return;
    var pos = posicaoPreparacao(prepLivro);
    var manter = $("#prep-manter-check");
    prepModo = "progresso";
    prepAguardando = false;
    prepAcoesAssinatura = "";
    var promessa = Player.preGerar(prepLivro, prepEscopo, null, {
      capitulo: pos.capitulo, frase: pos.frase,
      marcado: !!(manter && manter.checked)
    });
    atualizarModalPreparacao(snapPre(estadoPlayer()), true);
    promessa.catch(function (e) {
      toast(erroAmigavel(e, "Não consegui preparar agora."));
      atualizarModalPreparacao(snapPre(estadoPlayer()), true);
    });
  }
  function abrirPreparacao(livro, escopoInicial, forcarOpcoes) {
    if (!Player || !Player.preGerar) {
      toast("Preparação indisponível neste navegador.");
      return;
    }
    var snap = snapPre(estadoPlayer());
    prepLivro = livro || (snap ? livroPorId(snap.livroId) : null) ||
      livroTocando();
    if (!prepLivro && !snap) return;
    prepEscopo = ["janela", "capitulo", "livro"].indexOf(escopoInicial) >= 0
      ? escopoInicial : "capitulo";
    prepAguardando = false;
    prepAcoesAssinatura = "";
    prepDinamicoHtml = "";
    /* Um job por vez: se já há preparação de outro livro, o modal
       mostra o progresso DELA — título tem que ser o dela. */
    var mostrarProgresso = !forcarOpcoes && snap &&
      (prepAtiva(snap) || snap.status === "cancelado" ||
       snap.status === "erro");
    var tituloLivro = mostrarProgresso
      ? (snap.titulo || (prepLivro && prepLivro.titulo) || "livro")
      : (prepLivro && prepLivro.titulo) ||
        (snap && snap.titulo) || "livro";
    abrirDialogo('<h2 id="dialogo-titulo">Preparar para ouvir sem espera</h2>' +
      '<p class="prep-livro">' + esc(tituloLivro) + "</p>" +
      '<div id="prep-dinamico"></div>' +
      '<div class="acoes prep-acoes" id="prep-acoes"></div>',
      "dialogo-preparacao");
    prepModalAberto = true;
    var dialogo = $("#dialogo");
    dialogo.addEventListener("close", function aoFecharPrep() {
      dialogo.removeEventListener("close", aoFecharPrep);
      prepModalAberto = false;
      prepAguardando = false;
      renderPrepPill(estadoPlayer());
    });
    if (mostrarProgresso) {
      prepModo = "progresso";
      atualizarModalPreparacao(snap, true);
      return;
    }
    prepModo = "opcoes";
    prepEstimativas = {};
    renderOpcoesPre();
    var pedido = ++prepPedido;
    var pos = posicaoPreparacao(prepLivro);
    ["janela", "capitulo", "livro"].forEach(function (escopo) {
      Player.estimarPreGeracao(prepLivro, escopo, {
        capitulo: pos.capitulo, frase: pos.frase
      }).then(function (est) {
        if (pedido !== prepPedido || !prepModalAberto ||
            prepModo !== "opcoes") return;
        prepEstimativas[escopo] = est;
        renderOpcoesPre(true);
      }).catch(function (e) {
        if (pedido !== prepPedido || !prepModalAberto ||
            prepModo !== "opcoes") return;
        prepEstimativas[escopo] = { erro: erroAmigavel(e,
          "Não consegui calcular este escopo.") };
        renderOpcoesPre(true);
      });
    });
  }
  function rotuloChipPreparar(st) {
    var snap = snapPre(st);
    if (snap && st && String(snap.livroId) === String(st.bookId)) {
      if (prepAtiva(snap)) return "Preparando " + snap.percentual + "%";
      if (snap.status === "pronto") return "Preparado";
    }
    return "Preparar";
  }
  function renderPrepPill(st) {
    var el = $("#prep-pill");
    if (!el) return;
    var snap = snapPre(st);
    var mostrar = !!snap && !playerAberto &&
      prepPillOcultaId !== snap.id &&
      (prepAtiva(snap) || snap.status === "cancelado" ||
       snap.status === "erro" || snap.status === "pronto");
    if (!mostrar) {
      if (!el.hidden || el.innerHTML) { el.hidden = true; el.innerHTML = ""; }
      prepPillAssinatura = "";
      return;
    }
    var rotulo = snap.status === "pronto"
      ? "Pronto para ouvir sem espera"
      : snap.status === "pausado" || snap.status === "interrompido"
        ? "Preparação pausada em " + snap.percentual + "%"
        : snap.status === "cancelado" || snap.status === "erro"
          ? "Preparação parada em " + snap.percentual + "%"
          : "Preparando " +
            (snap.escopo === "livro" ? "livro"
              : snap.escopo === "janela" ? "janela"
              : "capítulo " + (snap.capitulo + 1)) + " · " +
            snap.percentual + "%" +
            (snap.etaSegundos != null
              ? " · faltam " + fmtEtaPre(snap.etaSegundos) : "");
    /* Atualiza no lugar: reconstruir a pílula a cada emit (até
       4×/s gerando) destruía o botão no meio do toque e perdia
       o foco. Só reconstrói quando job/status/ação mudam. */
    var assinaturaPill = [snap.id, snap.status, snap.retomavel].join("|");
    var abrirExistente = $("#prep-pill-abrir", el);
    if (assinaturaPill === prepPillAssinatura && abrirExistente) {
      el.hidden = false;
      abrirExistente.setAttribute("aria-label",
        rotulo + ". Abrir preparação");
      var bPill = $("b", abrirExistente);
      if (bPill) bPill.textContent = rotulo;
      var smallPill = $("small", abrirExistente);
      if (smallPill) {
        smallPill.textContent = (snap.titulo || "") + " · " +
          (snap.vozNome || "");
      }
      var barraPill = $(".prep-pill-barra i", el);
      if (barraPill) barraPill.style.width = snap.percentual + "%";
      return;
    }
    prepPillAssinatura = assinaturaPill;
    el.hidden = false;
    el.innerHTML =
      '<button type="button" class="prep-pill-main" id="prep-pill-abrir" ' +
      'aria-label="' + esc(rotulo + ". Abrir preparação") + '">' +
      icone(snap.status === "pronto" ? "cloud_done" : "download") +
      "<span><b>" + esc(rotulo) + "</b><small>" +
      esc(snap.titulo || "") + " · " + esc(snap.vozNome || "") +
      "</small></span></button>" +
      (snap.status === "gerando" || snap.status === "conferindo" ||
       snap.status === "preparando"
        ? '<button type="button" class="prep-pill-btn" id="prep-pill-pausar" ' +
          'aria-label="Pausar preparação">' + icone("pause") + "</button>"
        : snap.retomavel
          ? '<button type="button" class="prep-pill-btn" ' +
            'id="prep-pill-continuar" aria-label="Continuar preparação">' +
            icone("play_arrow", "fill") + "</button>"
          : snap.status === "pronto"
            ? '<button type="button" class="prep-pill-btn" ' +
              'id="prep-pill-ouvir" aria-label="Ouvir agora">' +
              icone("play_arrow", "fill") + "</button>" : "") +
      '<button type="button" class="prep-pill-btn" id="prep-pill-fechar" ' +
      'aria-label="Ocultar aviso da preparação">' + icone("close") +
      "</button>" +
      '<span class="prep-pill-barra" aria-hidden="true"><i style="width:' +
      snap.percentual + '%"></i></span>';
    $("#prep-pill-abrir").addEventListener("click", function () {
      abrirPreparacao(livroPorId(snap.livroId) || prepLivro, snap.escopo);
    });
    var pausar = $("#prep-pill-pausar");
    if (pausar) pausar.addEventListener("click", function () {
      Player.pausarPreGeracao();
    });
    var continuar = $("#prep-pill-continuar");
    if (continuar) continuar.addEventListener("click", function () {
      Player.continuarPreGeracao().catch(function (e) {
        toast(erroAmigavel(e, "Não consegui continuar a preparação."));
      });
    });
    var ouvir = $("#prep-pill-ouvir");
    if (ouvir) ouvir.addEventListener("click", function () {
      ouvirPreparacao(snap);
    });
    $("#prep-pill-fechar").addEventListener("click", function () {
      if (snap.status === "cancelado" || snap.status === "erro" ||
          snap.status === "pronto") {
        if (Player.descartarPreGeracao) Player.descartarPreGeracao();
      } else {
        prepPillOcultaId = snap.id;
        renderPrepPill(estadoPlayer());
      }
    });
  }
  function aoMudarPreparacao(st) {
    var snap = snapPre(st);
    renderPrepPill(st);
    if (prepModalAberto && prepModo === "progresso") {
      atualizarModalPreparacao(snap, false);
    }
    var statusDetalhe = $("#pregerar-status");
    if (statusDetalhe && snap &&
        String(snap.livroId) === String(livroAtualId)) {
      statusDetalhe.textContent = textoStatusPre(snap) +
        (prepAtiva(snap) ? " " + snap.percentual + "% · faltam " +
          fmtEtaPre(snap.etaSegundos) + "." : "");
    }
    var chave = snap ? snap.id + ":" + snap.status : "";
    if (snap && chave !== prepUltimoJobStatus) {
      var anterior = prepUltimoJobStatus;
      prepUltimoJobStatus = chave;
      if (anterior && anterior.indexOf(snap.id + ":") === 0) {
        if (snap.status === "pronto") {
          toast("Preparação pronta: ouvir sem espera.");
          if (prepAguardando && navigator.vibrate) navigator.vibrate(60);
        } else if (snap.status === "erro") {
          toast(snap.erro || "A preparação falhou.");
        }
      }
    }
  }


  /* ---------------- player ---------------- */
  function estadoPlayer() { return (Player && Player.state) || {}; }
  function statusVozPlayer(st) {
    if (!st.gerando) return st.erro || "";
    var seg = st.gerandoDesde
      ? Math.max(0, Math.round((Date.now() - st.gerandoDesde) / 1000)) : 0;
    var base = "Preparando a voz…" + (seg >= 3 ? " " + seg + "s" : "");
    return st.erro ? st.erro + " " + base : base;
  }
  /* Seção duvidosa (60–84%, ou >=85% em livro sem revisão): a
     narração pausa e pergunta, mostrando categoria/confiança e o
     porquê. A resposta fica gravada neste livro; Esc/fechar ouve
     sem gravar (na dúvida, reproduz). */
  function perguntarSecao(info) {
    var l = livroTocando();
    var sugerirPular = info.confianca >= 85;
    return dialogoEscolha(
      "<h2>" + (sugerirPular ? "Pular esta seção?" : "Ouvir esta seção?") + "</h2>" +
      "<p>Cheguei em <b>“" + esc(info.titulo) + "”</b>, que parece ser " +
      esc(info.rotulo.toLowerCase()) + " (" + info.confianca +
      "% de confiança)" +
      (info.motivos && info.motivos.length
        ? ": " + esc(info.motivos.join("; ")) : "") + ".</p>" +
      "<p>" + (sugerirPular
        ? "Na leitura recomendada, isso é pulado — mas nada é apagado e dá para ouvir depois na lista de capítulos."
        : "Não tenho certeza suficiente para pular sem perguntar.") +
      " Vou lembrar a sua escolha neste livro" +
      (l ? " (“" + esc(l.titulo || "livro") + "”)" : "") + ".</p>" +
      '<div class="acoes">' +
      '<button type="button" class="btn ' +
      (sugerirPular ? "btn-tonal" : "btn-primario") +
      '" id="secao-ouvir">' + icone("play_arrow") + " Ouvir</button>" +
      '<button type="button" class="btn ' +
      (sugerirPular ? "btn-primario" : "btn-tonal") +
      '" id="secao-pular">' + icone("skip_next") + " Pular</button></div>",
      [["#secao-ouvir", "ouvir"], ["#secao-pular", "pular"]]);
  }
  async function tocarLivro(livro, capitulo, frase) {
    if (!Player) { toast("Player indisponível neste navegador."); return; }
    if (Player.unlock) Player.unlock(); // dentro do gesto do toque
    var pos = posicaoLivro(livro);
    var cap = capitulo != null ? capitulo : (settings.retomarAoAbrir === false ? 0 : pos.capitulo);
    var fra = frase != null ? frase : (settings.retomarAoAbrir === false ? 0 : pos.frase);
    // So marca "ouvindo" quando a narracao comeca de verdade:
    // play que falha (voz nao baixada) nao joga o livro para
    // "Continuar ouvindo".
    function marcarOuvindo() {
      if (statusLivro(livro) !== "concluido") livro.status = "OUVINDO";
      livro.ultimoPlay = Date.now();
      DB.putBook(livro).catch(function () {});
    }
    capitulosPlayer = null;
    // Capítulo/frase passados por quem chamou = toque explícito
    // (lista de capítulos, marcador): ouve mesmo se for sumário.
    // Sem posição, é retomada e a regra das seções vale.
    var tocando = Player.play(livro, cap, fra,
      { explicito: capitulo != null });
    // sonoPadrao = 0 desliga um timer anterior ao começar a ouvir.
    var sono = Number(settings.sonoPadrao);
    Player.setSleep(sono === 0 || !isFinite(sono) ? null : sono);
    // Abrir o player só quando o play resolver: abrir antes montava
    // uma tela vazia em tela cheia (state.bookId ainda null), sem
    // botão de saída, e ninguém renderizava depois — parecia
    // congelado no primeiro play da sessão. A velocidade já é
    // aplicada dentro do play(); setSpeed aqui só reiniciava a voz.
    if (tocando && tocando.then) {
      tocando.then(function (ok) {
        if (ok) { marcarOuvindo(); abrirPlayer(); }
      }).catch(function (e) {
        toast(e && e.message ? e.message : "Não consegui começar a narração.");
      });
    } else {
      marcarOuvindo();
      abrirPlayer();
    }
  }
  function abrirPlayer() {
    renderPlayer();
    if (!$("#player").firstChild) { playerAberto = false; return; }
    playerAberto = true;
    $("#player").hidden = false;
    document.body.style.overflow = "hidden";
    // Player em tela cheia: o fundo sai da ordem de tabulacao e da
    // arvore de acessibilidade enquanto ele esta aberto.
    var appEl = $("#app");
    if (appEl) appEl.inert = true;
    var fechar = $("#player-fechar");
    if (fechar) fechar.focus();
    renderPrepPill(estadoPlayer());
  }
  function fecharPlayer() {
    playerAberto = false;
    $("#player").hidden = true;
    document.body.style.overflow = "";
    var appEl = $("#app");
    if (appEl) appEl.inert = false;
    var mini = $("#mini-abrir");
    if (mini && !$("#mini-player").hidden) mini.focus();
    renderPrepPill(estadoPlayer());
  }
  function sincronizarDesfoquePlayer() {
    var slider = $("#player-desfoque");
    if (slider) slider.value = Math.round((Number(settings.desfoque) || 0) * 100);
  }
  function livroTocando() {
    var st = estadoPlayer();
    return st.bookId != null ? livroPorId(st.bookId) : null;
  }
  function textoPontoSalvo(st) {
    st = st || estadoPlayer();
    var l = livroTocando();
    var ponto = l && l.pontoLeitura;
    var cap = ponto && String(l.id) === String(st.bookId)
      ? ponto.capitulo : (st.capitulo || 0);
    var fra = ponto && String(l.id) === String(st.bookId)
      ? ponto.frase : (st.frase || 0);
    return "Ponto salvo: capítulo " + (cap + 1) + " · frase " + (fra + 1);
  }
  /* Aviso de seção pulada: categoria/confiança na tela, com
     "ouvir mesmo assim" e a lista de capítulos. Nunca silêncio. */
  function htmlBannerSecaoPulada(st) {
    var pulada = st && st.secaoPulada;
    if (!pulada || pulada.em <= secaoPuladaDispensadaEm ||
        pulada.indice === (st.capitulo || 0)) return "";
    return '<div class="banner-secao" id="banner-secao" role="status">' +
      icone("skip_next") +
      "<span>Pulei <b>“" + esc(pulada.titulo) + "”</b> (" +
      esc(pulada.rotulo) + " · " + pulada.confianca +
      "% de confiança). Nada foi apagado.</span>" +
      '<button type="button" class="btn btn-tonal" id="banner-secao-ouvir">' +
      icone("play_arrow") + " Ouvir mesmo assim</button>" +
      '<button type="button" class="btn btn-texto" id="banner-secao-lista">' +
      "Ver capítulos</button>" +
      '<button type="button" class="btn-icone" id="banner-secao-fechar" ' +
      'aria-label="Fechar aviso de seção pulada">' + icone("close") +
      "</button></div>";
  }
  function ligarBannerSecaoPulada(raiz) {
    var ouvir = $("#banner-secao-ouvir", raiz);
    if (ouvir) ouvir.addEventListener("click", async function () {
      var st = estadoPlayer(), l = livroTocando();
      if (!l || !st.secaoPulada) return;
      var indice = st.secaoPulada.indice;
      secaoPuladaDispensadaEm = st.secaoPulada.em;
      await definirEscolhaSecao(l, indice, "ouvir");
      tocarLivro(l, indice, 0);
    });
    var lista = $("#banner-secao-lista", raiz);
    if (lista) lista.addEventListener("click", menuCapitulosPlayer);
    var fechar = $("#banner-secao-fechar", raiz);
    if (fechar) fechar.addEventListener("click", function () {
      var st = estadoPlayer();
      if (st.secaoPulada) secaoPuladaDispensadaEm = st.secaoPulada.em;
      var banner = $("#banner-secao", raiz);
      if (banner) banner.remove();
    });
  }
  /* Lista de capítulos do player: inclui as seções puladas
     (sumário pulado continua navegável), com categoria/confiança,
     estado e troca pular/ouvir lembrada neste livro. */
  async function menuCapitulosPlayer() {
    var st = estadoPlayer(), l = livroTocando();
    if (!l) return;
    if (!capitulosPlayer && DB) {
      try { capitulosPlayer = (await DB.getChapters(l.id)) || []; }
      catch (e) { capitulosPlayer = []; }
    }
    var capitulos = capitulosPlayer || [];
    abrirDialogo(
      "<h2>Capítulos</h2>" +
      '<p>Toque para ouvir a partir do capítulo — inclusive seção ' +
      "pulada. A escolha pular/ouvir fica lembrada neste livro.</p>" +
      '<div class="lista-capitulos-player">' +
      capitulos.map(function (c, i) {
        var info = infoSecaoCapitulo(l, capitulos, i);
        var alternar = info && !info.protegido && info.confianca >= 60
          ? '<button type="button" class="btn btn-texto btn-secao" ' +
            'data-player-secao-alternar="' + i + '">' +
            (info.decisao === "pular" ? "Não pular" : "Pular na leitura") +
            "</button>"
          : "";
        return '<div class="capitulo-linha"><button type="button" ' +
          'class="capitulo-item' + (i === (st.capitulo || 0) ? " atual" : "") +
          '" data-player-capitulo="' + i + '"><span class="num">' + (i + 1) +
          '</span><span class="info"><b>' +
          esc(c.titulo || "Capítulo " + (i + 1)) + "</b><span>" +
          ((c.frases || []).length) +
          (((c.frases || []).length) === 1 ? " frase" : " frases") +
          "</span>" + seloSecaoHtml(info) + "</span>" +
          icone("play_arrow") + "</button>" + alternar + "</div>";
      }).join("") + "</div>" +
      '<div class="acoes"><button type="button" class="btn btn-texto" ' +
      "data-fechar>Fechar</button></div>", "dialogo-capitulos");
    $$("[data-player-capitulo]").forEach(function (b) {
      b.addEventListener("click", function () {
        fecharDialogo();
        tocarLivro(l, Number(b.dataset.playerCapitulo), 0);
      });
    });
    $$("[data-player-secao-alternar]").forEach(function (b) {
      b.addEventListener("click", async function () {
        var i = Number(b.dataset.playerSecaoAlternar);
        var info = infoSecaoCapitulo(l, capitulos, i);
        await definirEscolhaSecao(l, i,
          info && info.decisao === "pular" ? "ouvir" : "pular");
        menuCapitulosPlayer();
      });
    });
    var atual = $(".lista-capitulos-player .capitulo-item.atual");
    if (atual) atual.scrollIntoView({ block: "center" });
  }
  /* ---------- ler a partir daqui ----------
     Toque na frase ouve dali; toque longo/clique direito abre o
     menu; "Escolher ponto" marca a frase e confirma antes de
     mover a leitura. A referência capítulo/frase fica gravada
     (pontoLeitura) e o destaque acompanha a narração. */
  function referenciaFrase(capitulo, frase) {
    var cap = capitulosPlayer && capitulosPlayer[capitulo];
    return "capítulo " + (capitulo + 1) +
      (cap && cap.titulo ? " (“" + cap.titulo + "”)" : "") +
      " · frase " + (frase + 1);
  }
  function trechoFrase(capitulo, frase) {
    var cap = capitulosPlayer && capitulosPlayer[capitulo];
    var texto = cap && cap.frases ? String(cap.frases[frase] || "") : "";
    return texto.length > 140 ? texto.slice(0, 140).trim() + "…" : texto;
  }
  function lerAPartirDaqui(frase, tocarAgora) {
    var st = estadoPlayer();
    definirModoEscolherPonto(false);
    Player.seekSentence(frase);
    if (tocarAgora && !estadoPlayer().tocando) Player.toggle();
    toast("Lendo a partir do " + referenciaFrase(st.capitulo || 0, frase) + ".");
  }
  function menuFrase(frase) {
    var st = estadoPlayer();
    var capitulo = st.capitulo || 0;
    dialogoEscolha(
      "<h2>Ler a partir daqui?</h2>" +
      "<p><b>" + esc(referenciaFrase(capitulo, frase)) + "</b></p>" +
      (trechoFrase(capitulo, frase)
        ? '<p class="trecho-frase">“' + esc(trechoFrase(capitulo, frase)) + '”</p>'
        : "") +
      "<p>O ponto fica gravado neste livro (capítulo e frase) e o " +
      "destaque acompanha a narração a partir daí.</p>" +
      '<div class="acoes">' +
      '<button type="button" class="btn btn-texto" id="frase-cancelar">Cancelar</button>' +
      '<button type="button" class="btn btn-tonal" id="frase-marcar">' +
      icone("bookmark_add") + " Só marcar o ponto</button>" +
      '<button type="button" class="btn btn-primario" id="frase-ler">' +
      icone("play_arrow") + " Ler a partir daqui</button></div>",
      [["#frase-ler", "ler"], ["#frase-marcar", "marcar"],
       ["#frase-cancelar", "cancelar"]]).then(function (escolha) {
        if (escolha === "ler") lerAPartirDaqui(frase, true);
        else if (escolha === "marcar") {
          Player.seekSentence(frase);
          toast("Ponto marcado: " + referenciaFrase(capitulo, frase) + ".");
        }
      });
  }
  function definirModoEscolherPonto(ativo) {
    modoEscolherPonto = !!ativo;
    if (!modoEscolherPonto) pontoEscolhido = null;
    var btn = $("#btn-escolher-ponto");
    if (btn) {
      btn.classList.toggle("ativo", modoEscolherPonto);
      btn.setAttribute("aria-pressed", String(modoEscolherPonto));
    }
    var dica = $("#acompanhar-dica");
    if (dica) {
      dica.textContent = modoEscolherPonto
        ? "Escolha o ponto: toque na frase onde a leitura deve começar."
        : "Toque numa frase para ouvir a partir dela. Toque longo (ou clique direito) abre “Ler a partir daqui”.";
    }
    $$("#acompanhar-texto .frase.escolhida").forEach(function (el) {
      el.classList.remove("escolhida");
    });
    atualizarBarraEscolherPonto();
  }
  function atualizarBarraEscolherPonto() {
    var barra = $("#escolher-ponto-bar");
    if (!barra) return;
    if (!modoEscolherPonto || !pontoEscolhido) {
      barra.hidden = true;
      barra.innerHTML = "";
      return;
    }
    barra.hidden = false;
    barra.innerHTML =
      "<span><b>Ler a partir daqui?</b> " +
      esc(referenciaFrase(pontoEscolhido.capitulo, pontoEscolhido.frase)) +
      (trechoFrase(pontoEscolhido.capitulo, pontoEscolhido.frase)
        ? " — “" + esc(trechoFrase(pontoEscolhido.capitulo, pontoEscolhido.frase)) + "”"
        : "") + "</span>" +
      '<button type="button" class="btn btn-primario" id="ponto-ler">' +
      icone("play_arrow") + " Ler a partir daqui</button>" +
      '<button type="button" class="btn btn-texto" id="ponto-cancelar">Cancelar</button>';
    $("#ponto-ler", barra).addEventListener("click", function () {
      if (pontoEscolhido) lerAPartirDaqui(pontoEscolhido.frase, true);
    });
    $("#ponto-cancelar", barra).addEventListener("click", function () {
      definirModoEscolherPonto(false);
    });
  }
  function renderPlayer() {
    var st = estadoPlayer(), l = livroTocando();
    var el = $("#player");
    if (!st.bookId && !l) { fecharPlayer(); return; }
    var capa = st.capaUrl || capaUrl(l);
    var titulo = st.titulo || (l && l.titulo) || "Sem título";
    var autor = st.autor || (l && l.autor) || "";
    var total = st.totalFrases || 0, frase = st.frase || 0;
    var passoV = Number(settings.passoVoltar) || 15, passoA = Number(settings.passoAvancar) || 15;
    var velocidade = Number(st.velocidade || settings.velocidadePadrao || 1);
    var sonoAtivo = st.sonoFimCapitulo || (st.sonoRestanteMs != null && st.sonoRestanteMs > 0);
    var desfoqueValor = Math.round((Number(settings.desfoque) || 0) * 100);
    el.dataset.semCapa = capa && settings.capaTelaCheia !== false ? "0" : "1";
    el.innerHTML =
      '<div class="player-fundo" aria-hidden="true"></div>' +
      '<div class="player-veu" aria-hidden="true"></div>' +
      '<div class="player-conteudo">' +
      '<div class="player-topo"><button type="button" class="btn-icone" id="player-fechar" aria-label="Minimizar player">' +
      icone("expand_more") + '</button><span class="rotulo">Tocando agora</span>' +
      '<button type="button" class="btn-icone" id="player-detalhe" aria-label="Ver detalhes do livro">' +
      icone("info") + "</button></div>" +
      '<div class="player-capa">' + capaHtml(l || { titulo: titulo, capaUrl: capa }) + "</div>" +
      '<div class="player-titulo"><h1>' + esc(titulo) + "</h1><p>" + esc(autor) + "</p></div>" +
      '<span class="player-capitulo">' + icone("menu_book") +
      esc(st.capituloTitulo || "Capítulo " + ((st.capitulo || 0) + 1)) + "</span>" +
      htmlBannerSecaoPulada(st) +
      '<p class="player-status" id="player-status" role="status" aria-live="polite">' +
      esc(statusVozPlayer(st)) + "</p>" +
      '<div class="player-progresso"><input type="range" id="player-frase" min="0" max="' +
      Math.max(0, total - 1) + '" step="1" value="' + frase +
      '" aria-label="Posição no capítulo" aria-valuetext="Frase ' +
      (total ? frase + 1 : 0) + " de " + total + '">' +
      '<div class="player-tempos"><span>Frase ' + (total ? frase + 1 : 0) + " de " + total + "</span>" +
      "<span>≈ " + fmtDuracao(Math.max(0, total - frase) * 0.07 / velocidade) + " restantes</span></div></div>" +
      '<div class="player-controles">' +
      '<button type="button" class="passo-btn" id="player-voltar" aria-label="Voltar ' + passoV + ' segundos">' +
      icone("replay") + "<b>" + passoV + "</b></button>" +
      '<button type="button" class="play-gigante" id="player-play" aria-label="' +
      (st.tocando ? "Pausar" : "Tocar") + '">' + icone(st.tocando ? "pause" : "play_arrow", "fill") + "</button>" +
      '<button type="button" class="passo-btn" id="player-avancar" aria-label="Avançar ' + passoA + ' segundos">' +
      icone("replay") + "<b>" + passoA + "</b></button></div>" +
      '<div class="player-acoes">' +
      '<button type="button" class="player-chip" id="player-velocidade" aria-label="Velocidade da narração, ' +
      String(velocidade).replace(".", ",") + ' vezes">' + icone("speed") +
      String(velocidade).replace(".", ",") + "×</button>" +
      '<button type="button" class="player-chip' + (sonoAtivo ? " ativo" : "") +
      '" id="player-sono" aria-label="Timer de sono' +
      (st.sonoFimCapitulo ? ", fim do capítulo"
        : st.sonoRestanteMs ? ", " + Math.ceil(st.sonoRestanteMs / 60000) + (Math.ceil(st.sonoRestanteMs / 60000) === 1 ? " minuto restante" : " minutos restantes")
        : ", desligado") + '">' +
      icone("bedtime") + " Sono" +
      (st.sonoFimCapitulo ? " · fim do capítulo"
        : st.sonoRestanteMs ? " · " + Math.ceil(st.sonoRestanteMs / 60000) + " min" : "") + "</button>" +
      '<button type="button" class="player-chip" id="player-voz" aria-label="Escolher a voz da narração. Atual: ' +
      esc(nomeVozAtualPlayer()) + '">' + icone("graphic_eq") +
      '<span id="player-voz-nome">Voz · ' + esc(nomeVozAtualPlayer()) + "</span></button>" +
      '<button type="button" class="player-chip" id="player-preparar" ' +
      'aria-label="Preparar áudio para ouvir sem espera">' +
      icone("download") + '<span id="player-preparar-rotulo">' +
      esc(rotuloChipPreparar(st)) + "</span></button>" +
      '<button type="button" class="player-chip" id="player-marcar">' + icone("bookmark_add") + " Marcar</button>" +
      '<button type="button" class="player-chip" id="player-capitulos">' +
      icone("playlist_play") + " Capítulos</button>" +
      '<button type="button" class="player-chip" id="player-cap-ant" aria-label="Capítulo anterior">' +
      icone("skip_previous") + "</button>" +
      '<button type="button" class="player-chip" id="player-cap-prox" aria-label="Próximo capítulo">' +
      icone("skip_next") + "</button></div>" +
      '<section class="acompanhar" aria-label="Acompanhar leitura">' +
      '<div class="acompanhar-cabeca">' + icone("menu_book") +
      '<span class="acompanhar-titulo">Acompanhar leitura</span>' +
      '<span class="ponto-salvo" id="ponto-salvo">' +
      esc(textoPontoSalvo(st)) + "</span>" +
      '<button type="button" class="player-chip chip-escolher-ponto' +
      (modoEscolherPonto ? " ativo" : "") +
      '" id="btn-escolher-ponto" aria-pressed="' + modoEscolherPonto + '">' +
      icone("touch_app") + " Escolher ponto</button></div>" +
      '<p class="acompanhar-dica" id="acompanhar-dica">' +
      (modoEscolherPonto
        ? "Escolha o ponto: toque na frase onde a leitura deve começar."
        : "Toque numa frase para ouvir a partir dela. Toque longo (ou clique direito) abre “Ler a partir daqui”.") +
      "</p>" +
      '<div class="escolher-ponto-bar" id="escolher-ponto-bar" hidden></div>' +
      '<div class="acompanhar-texto" id="acompanhar-texto"><p>Carregando o texto do capítulo…</p></div></section>' +
      '<label class="desfoque-linha">' + icone("tune") + " Desfoque" +
      '<input type="range" id="player-desfoque" min="0" max="100" step="1" value="' + desfoqueValor +
      '" aria-label="Desfoque da capa de fundo"></label>' +
      "</div>";
    // Fundo da capa: URL validada e aplicada via propriedade (sem
    // interpolar em CSS — backup adulterado não injeta estilo).
    var fundo = $(".player-fundo", el);
    var capaSegura = capa && settings.capaTelaCheia !== false ? urlCapaSegura(capa) : null;
    if (fundo && capaSegura) {
      fundo.style.backgroundImage =
        'url("' + capaSegura.replace(/["\\\n\r]/g, "") + '")';
    }
    // avançar usa o ícone espelhado
    var av = $("#player-avancar .msr");
    if (av) av.style.transform = "scaleX(-1)";

    $("#player-fechar").addEventListener("click", fecharPlayer);
    $("#player-detalhe").addEventListener("click", function () {
      fecharPlayer();
      if (st.bookId != null) navegar("detalhe", st.bookId);
    });
    $("#player-play").addEventListener("click", function () { Player.toggle(); });
    $("#player-voltar").addEventListener("click", function () { Player.skip(-passoV); });
    $("#player-avancar").addEventListener("click", function () { Player.skip(passoA); });
    $("#player-frase").addEventListener("change", function (e) { Player.seekSentence(Number(e.target.value)); });
    $("#player-velocidade").addEventListener("click", menuVelocidade);
    $("#player-sono").addEventListener("click", menuSono);
    $("#player-marcar").addEventListener("click", dialogoMarcador);
    $("#player-preparar").addEventListener("click", function () {
      abrirPreparacao(livroTocando(), "capitulo");
    });
    $("#player-voz").addEventListener("click", function () { menuVozesPlayer(); });
    $("#player-cap-ant").addEventListener("click", function () { trocarCapitulo(-1); });
    $("#player-cap-prox").addEventListener("click", function () { trocarCapitulo(1); });
    $("#player-capitulos").addEventListener("click", menuCapitulosPlayer);
    $("#btn-escolher-ponto").addEventListener("click", function () {
      definirModoEscolherPonto(!modoEscolherPonto);
    });
    ligarBannerSecaoPulada(el);
    if (pontoEscolhido && pontoEscolhido.capitulo !== (st.capitulo || 0)) {
      pontoEscolhido = null; // capítulo mudou: seleção antiga não vale
    }
    atualizarBarraEscolherPonto();
    $("#player-desfoque").addEventListener("input", function (e) {
      definirSetting("desfoque", Number(e.target.value) / 100);
    });
    renderAcompanhar();
    obterVozes().then(function () {
      var chip = $("#player-voz-nome");
      if (chip) chip.textContent = "Voz · " + nomeVozAtualPlayer();
    }).catch(function () {});
  }
  async function trocarCapitulo(delta) {
    var st = estadoPlayer(), l = livroTocando();
    if (!l) return;
    var destino = Math.max(0, (st.capitulo || 0) + delta);
    var p = Player.play(l, destino, 0, { explicito: true });
    if (p && p.catch) p.catch(function () { toast("Não há capítulo nessa direção."); });
  }
  var janelaInicio = 0, janelaFim = 0, fraseDestacada = -1;
  async function renderAcompanhar() {
    var alvo = $("#acompanhar-texto");
    if (!alvo) return;
    var st = estadoPlayer();
    if (!capitulosPlayer && st.bookId != null && DB) {
      try { capitulosPlayer = (await DB.getChapters(st.bookId)) || []; }
      catch (e) { capitulosPlayer = []; }
    }
    if (!$("#acompanhar-texto")) return;
    var cap = capitulosPlayer && capitulosPlayer[st.capitulo || 0];
    if (!cap || !(cap.frases || []).length) {
      alvo.innerHTML = "<p>Texto do capítulo indisponível.</p>";
      return;
    }
    // Janela de frases: capítulo gigante não vira dezenas de
    // milhares de spans/listeners (congelava o celular). Mostra
    // ±150 frases em volta da atual; a janela recentraliza quando
    // a narração chega perto da borda (atualizarPlayerLeve).
    var atual = st.frase || 0;
    var JANELA = 150;
    janelaInicio = Math.max(0, atual - JANELA);
    janelaFim = Math.min(cap.frases.length, atual + JANELA + 1);
    fraseDestacada = atual;
    alvo.innerHTML = cap.frases.slice(janelaInicio, janelaFim).map(function (f, k) {
      var i = janelaInicio + k;
      var escolhida = pontoEscolhido &&
        pontoEscolhido.capitulo === (st.capitulo || 0) &&
        pontoEscolhido.frase === i;
      return '<span class="frase' + (i === atual ? " atual" : "") +
        (escolhida ? " escolhida" : "") +
        '" data-frase="' + i + '" tabindex="' + (i === atual ? "0" : "-1") + '"' +
        (i === atual ? ' aria-current="true"' : "") +
        ' role="button" aria-label="Ouvir a partir da frase ' + (i + 1) +
        '. Toque longo abre Ler a partir daqui">' +
        esc(f) + "</span> ";
    }).join("");
    if (!alvo.dataset.delegado) {
      alvo.dataset.delegado = "1";
      var suprimirClique = false;
      var menuAbertoEm = 0;
      function fraseDoEvento(e) {
        var el = e.target.closest("[data-frase]");
        return el ? { el: el, frase: Number(el.dataset.frase) } : null;
      }
      function tocarFrase(frase, el) {
        if (modoEscolherPonto) {
          // Modo escolher ponto: marca e confirma antes de mover.
          pontoEscolhido = {
            capitulo: estadoPlayer().capitulo || 0, frase: frase
          };
          $$(".frase.escolhida", alvo).forEach(function (x) {
            x.classList.remove("escolhida");
          });
          if (el) el.classList.add("escolhida");
          atualizarBarraEscolherPonto();
          return;
        }
        Player.seekSentence(frase);
      }
      alvo.addEventListener("click", function (e) {
        if (suprimirClique) { suprimirClique = false; return; }
        var alvoFrase = fraseDoEvento(e);
        if (alvoFrase) tocarFrase(alvoFrase.frase, alvoFrase.el);
      });
      alvo.addEventListener("keydown", function (e) {
        var alvoFrase = fraseDoEvento(e);
        if (!alvoFrase) return;
        if (e.key === "Enter" && e.shiftKey) {
          e.preventDefault();
          menuFrase(alvoFrase.frase);
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          tocarFrase(alvoFrase.frase, alvoFrase.el);
        }
      });
      // Toque longo (celular) e clique direito (desktop) abrem
      // "Ler a partir daqui" sem mover a leitura antes da hora.
      var pressTimer = null, pressX = 0, pressY = 0;
      function cancelarPress() {
        if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
      }
      alvo.addEventListener("pointerdown", function (e) {
        var alvoFrase = fraseDoEvento(e);
        if (!alvoFrase || (e.pointerType === "mouse" && e.button !== 0)) return;
        pressX = e.clientX; pressY = e.clientY;
        cancelarPress();
        pressTimer = setTimeout(function () {
          pressTimer = null;
          suprimirClique = true;
          menuAbertoEm = Date.now();
          menuFrase(alvoFrase.frase);
        }, 550);
      });
      alvo.addEventListener("pointermove", function (e) {
        if (pressTimer &&
            Math.hypot(e.clientX - pressX, e.clientY - pressY) > 12) {
          cancelarPress(); // rolando o texto, não é toque longo
        }
      });
      ["pointerup", "pointercancel", "pointerleave"].forEach(function (ev) {
        alvo.addEventListener(ev, cancelarPress);
      });
      alvo.addEventListener("contextmenu", function (e) {
        var alvoFrase = fraseDoEvento(e);
        if (!alvoFrase) return;
        e.preventDefault();
        if (Date.now() - menuAbertoEm < 700) return; // já abriu no toque longo
        suprimirClique = true;
        menuAbertoEm = Date.now();
        menuFrase(alvoFrase.frase);
      });
    }
    rolarParaFraseAtual(false);
  }
  function rolarParaFraseAtual(suave) {
    var alvo = $("#acompanhar-texto"), atual = $(".frase.atual", alvo || document);
    if (!alvo || !atual) return;
    var caixa = alvo.getBoundingClientRect(), frase = atual.getBoundingClientRect();
    alvo.scrollTo({
      top: alvo.scrollTop + (frase.top - caixa.top) -
        alvo.clientHeight / 2 + frase.height / 2,
      behavior: suave && !settings.reduzirAnimacoes && settings.animacoes !== false ? "smooth" : "auto"
    });
  }
  function atualizarPlayerLeve() {
    // atualiza só o que muda a cada frase, sem remontar a tela (preserva rolagem/foco)
    var st = estadoPlayer();
    var play = $("#player-play");
    if (play) {
      play.innerHTML = icone(st.tocando ? "pause" : "play_arrow", "fill");
      play.setAttribute("aria-label", st.tocando ? "Pausar" : "Tocar");
    }
    var slider = $("#player-frase");
    if (slider && document.activeElement !== slider) {
      slider.max = Math.max(0, (st.totalFrases || 1) - 1);
      slider.value = st.frase || 0;
      slider.setAttribute("aria-valuetext",
        "Frase " + ((st.frase || 0) + 1) + " de " + (st.totalFrases || 0));
    }
    var tempos = $(".player-tempos");
    if (tempos) {
      var velocidade = Number(st.velocidade || 1);
      tempos.innerHTML = "<span>Frase " + ((st.frase || 0) + 1) + " de " + (st.totalFrases || 0) + "</span>" +
        "<span>≈ " + fmtDuracao(Math.max(0, (st.totalFrases || 0) - (st.frase || 0)) * 0.07 / velocidade) + " restantes</span>";
    }
    var capRotulo = $(".player-capitulo");
    if (capRotulo && st.capituloTitulo)
      capRotulo.innerHTML = icone("menu_book") + esc(st.capituloTitulo);
    var pontoSalvo = $("#ponto-salvo");
    if (pontoSalvo) pontoSalvo.textContent = textoPontoSalvo(st);
    // Banner de seção pulada que surge durante o avanço natural
    // (o render completo só acontece na troca de capítulo).
    if (st.secaoPulada && st.secaoPulada.em > secaoPuladaDispensadaEm &&
        st.secaoPulada.indice !== (st.capitulo || 0) &&
        !$("#banner-secao") && capRotulo) {
      capRotulo.insertAdjacentHTML("afterend", htmlBannerSecaoPulada(st));
      ligarBannerSecaoPulada($("#player"));
    }
    var vel = $("#player-velocidade");
    if (vel) vel.innerHTML = icone("speed") + String(Number(st.velocidade || 1)).replace(".", ",") + "×";
    var sono = $("#player-sono");
    if (sono) {
      var ativo = st.sonoFimCapitulo || (st.sonoRestanteMs != null && st.sonoRestanteMs > 0);
      sono.classList.toggle("ativo", !!ativo);
      sono.innerHTML = icone("bedtime") + " Sono" +
        (st.sonoFimCapitulo ? " · fim do capítulo"
          : st.sonoRestanteMs ? " · " + Math.ceil(st.sonoRestanteMs / 60000) + " min" : "");
    }
    var vozChip = $("#player-voz-nome");
    if (vozChip) vozChip.textContent = "Voz · " + nomeVozAtualPlayer();
    var prepChip = $("#player-preparar-rotulo");
    if (prepChip) prepChip.textContent = rotuloChipPreparar(st);
    var prepBtn = $("#player-preparar");
    if (prepBtn) {
      var snapChip = snapPre(st);
      prepBtn.classList.toggle("ativo", !!snapChip &&
        String(snapChip.livroId) === String(st.bookId) &&
        (prepAtiva(snapChip) || snapChip.status === "pronto"));
    }
    var statusPlayer = $("#player-status");
    if (statusPlayer) {
      var textoStatus = statusVozPlayer(st);
      if (statusPlayer.textContent !== textoStatus) {
        statusPlayer.textContent = textoStatus;
      }
    }
    // Destaque só quando a frase muda: o ticker do sono emite 1x/s
    // e varrer/rolar o capítulo inteiro a cada segundo travava a
    // tela. Toggle só na frase anterior e na atual.
    var texto = $("#acompanhar-texto");
    if (texto && (st.frase || 0) !== fraseDestacada) {
      var capAtual = capitulosPlayer && capitulosPlayer[st.capitulo || 0];
      var totalCap = capAtual ? (capAtual.frases || []).length : 0;
      if (!texto.firstChild || !totalCap ||
          (janelaInicio > 0 && (st.frase || 0) < janelaInicio + 20) ||
          (st.frase || 0) > janelaFim - 21 && janelaFim < totalCap) {
        renderAcompanhar();
      } else {
        var anterior = texto.querySelector('[data-frase="' + fraseDestacada + '"]');
        if (anterior) {
          anterior.classList.remove("atual");
          anterior.removeAttribute("aria-current");
          anterior.setAttribute("tabindex", "-1");
        }
        var nova = texto.querySelector('[data-frase="' + (st.frase || 0) + '"]');
        if (nova) {
          nova.classList.add("atual");
          nova.setAttribute("aria-current", "true");
          nova.setAttribute("tabindex", "0");
        }
        fraseDestacada = st.frase || 0;
        if (settings.destaqueFrase !== false) rolarParaFraseAtual(true);
      }
    }
  }

  /* ---------------- vozes dentro do player ----------------
     A lista reúne, sem duplicar, as vozes reais do aparelho e o
     catálogo do Audiolivros. Só entra como selecionável quem já
     consegue narrar aqui: Kokoro/Piper baixadas ou para baixar.
     Expressivas entram na lista: narram no motor leve do aparelho. */
  function idVozEfetivaPlayer() {
    var l = livroTocando();
    var id = String(settings.vozPadrao || (l && l.vozId) || "kokoro:dora");
    return /^voicestudio-/.test(id) ? "kokoro:dora" : id;
  }
  function nomeVozAtualPlayer() {
    var st = estadoPlayer();
    if (st.bookId != null && st.vozEfetivaId && st.vozEscolhidaId &&
        st.vozEfetivaId !== st.vozEscolhidaId) {
      return nomeVozPorId(st.vozEscolhidaId) + " (tocando: " +
        (st.vozEfetivaNome || nomeVozPorId(st.vozEfetivaId)) + ")";
    }
    return nomeVozPorId(idVozEfetivaPlayer());
  }
  function nomeVozPorId(id) {
    if (id === "navegador-padrao") return "Reserva do aparelho";
    if (id === "online:francisca") return "Francisca Rápida";
    if (id === "online:antonio") return "Antônio Rápido";
    var catalogo = CatalogoVozes && CatalogoVozes.CATALOGO.filter(function (v) {
      return v.id === id;
    })[0];
    if (catalogo) return catalogo.nome;
    var piper = PiperVoices && PiperVoices.list().filter(function (v) {
      return v.id === id;
    })[0];
    if (piper) return piper.nome.replace(/\s*\(neural\)\s*$/i, "");
    var navegador = (vozesCache || []).filter(function (v) {
      return String(vozId(v)) === id;
    })[0];
    if (navegador) return vozNome(navegador);
    if (id === "voicestudio-criada") return "Voz criada";
    if (id === "voicestudio-clonada") return "Minha voz";
    return "Escolher";
  }
  async function selecionarVozPlayer(id, nome, contexto) {
    pararAmostras();
    if (window.speechSynthesis) speechSynthesis.cancel();
    definirSetting("vozPadrao", id);
    // Troca no motor ANTES de salvar no banco: a frase atual já
    // recomeça na voz nova, sem esperar o IndexedDB.
    if (Player && Player.setVoice) Player.setVoice(id);
    var l = livroTocando();
    if (l) {
      l.vozId = id;
      /* Não esperar o IndexedDB para retomar o som: banco lento
         prendia a troca de voz em "processando". */
      DB.putBook(l).catch(function () { /* padrão já ficou salvo */ });
    }
    else if (Player && estadoPlayer().tocando)
      Player.seekSentence(estadoPlayer().frase || 0);
    if (contexto && contexto.retomar && Player && !estadoPlayer().tocando)
      Player.toggle();
    if (contexto) contexto.previewPausou = false;
    var chip = $("#player-voz-nome");
    if (chip) chip.textContent = "Voz · " + nomeVozAtualPlayer();
    toast("Voz ativa: " + nome + ".");
  }
  var dialogoEscVoltar = null;
  var menuVozesContextoAtual = null;
  var menuVozesFechamentoLigado = false;
  async function menuVozesPlayer(contexto, focoId) {
    contexto = contexto || {
      retomar: !!(Player && estadoPlayer().tocando),
      previewPausou: false,
      transicao: false,
      ativo: true,
      carregado: false,
      pedido: 0
    };
    contexto.ativo = true;
    contexto.transicao = false;
    var pedido = ++contexto.pedido;
    var dialogo = $("#dialogo");
    var rolagem = dialogo && dialogo.open ? dialogo.scrollTop : 0;
    if (menuVozesContextoAtual !== contexto) {
      menuVozesContextoAtual = contexto;
      if (!menuVozesFechamentoLigado) {
        menuVozesFechamentoLigado = true;
        dialogo.addEventListener("close", function () {
          var contexto = menuVozesContextoAtual;
          if (!contexto) return;
        if (contexto.transicao) {
          if (dialogoEscVoltar) {
            var voltar = dialogoEscVoltar;
            dialogoEscVoltar = null;
            setTimeout(voltar, 0);
          }
          return;
        }
        if (contexto.downloadAtivo) contexto.naoReabrir = true;
        contexto.ativo = false;
        pararAmostras();
        if (window.speechSynthesis) speechSynthesis.cancel();
        if (contexto.previewPausou && contexto.retomar && Player &&
            !estadoPlayer().tocando) Player.toggle();
          contexto.previewPausou = false;
        });
      }
    }
    if (!contexto.carregado || !dialogo.open) {
      abrirDialogo('<div class="vozes-player-cabeca"><div><h2 id="dialogo-titulo">Voz da narração</h2>' +
        '<p>Procurando as vozes deste aparelho…</p></div>' +
        '<button type="button" class="btn-icone" data-fechar aria-label="Fechar lista de vozes">' +
        icone("close") + "</button></div>", "dialogo-vozes");
    }
    carregarAmostrasNovas().catch(function () { return null; });
    carregarAmostrasPiper().catch(function () { return null; });
    var resultados = await Promise.all([
      obterVozes().catch(function () { return []; }),
      PiperVoices
        ? PiperVoices.refresh().catch(function () { return PiperVoices.list(); })
        : Promise.resolve([]),
      KokoroVoices
        ? KokoroVoices.refresh().catch(function () { return KokoroVoices.list(); })
        : Promise.resolve([])
    ]);
    if (!contexto.ativo || pedido !== contexto.pedido || !dialogo.open) return;
    var vozesAparelho = resultados[0] || [];
    catalogoPiper = resultados[1] || [];
    catalogoKokoro = resultados[2] || [];
    contexto.carregado = true;
    var atual = idVozEfetivaPlayer();

    function linhaPlayer(opcoes) {
      var ativa = atual === String(opcoes.id);
      var selos = (opcoes.selos || []).map(function (selo) {
        return seloVoz(selo[0], selo[1] || "");
      }).join("") + (ativa
        ? seloVoz(opcoes.disponivel ? "Ativa"
          : opcoes.pendente ? "Ativa — falta baixar" : "Salva, indisponível", "selo-uso") : "");
      return '<div class="voz-item voz-player-item' + (ativa ? " voz-ativa" : "") +
        '">' +
        '<span class="voz-icone">' + icone(opcoes.icone || "graphic_eq") + "</span>" +
        '<span class="info"><b>' + esc(opcoes.nome) + '</b><span class="selos-voz">' + selos + "</span>" +
        '<span class="voz-perfil">' + esc(opcoes.detalhe || "") + "</span>" +
        (opcoes.statusId
          ? '<span class="voz-status" data-neural-status="' + esc(opcoes.statusId) + '"></span>' : "") +
        '</span><span class="voz-acoes">' + (opcoes.amostra || "") + (opcoes.acao || "") +
        "</span></div>";
    }
    function botaoAmostra(atributos, nome, rotulo) {
      return '<button type="button" class="btn btn-tonal" ' + atributos +
        ' aria-label="Ouvir amostra de ' + esc(nome) + '">' + icone("play_arrow") +
        " " + esc(rotulo || "Ouvir amostra") + "</button>";
    }
    function botaoSelecionar(id, nome, disponivel) {
      var ativa = atual === String(id);
      return '<button type="button" class="btn ' + (disponivel && !ativa ? "btn-primario" : "btn-tonal") +
        '" data-player-selecionar-voz="' + esc(id) + '" data-nome-voz="' + esc(nome) + '"' +
        ' aria-pressed="' + ativa + '"' + (!disponivel || ativa ? " disabled" : "") + ">" +
        icone(ativa ? "check" : "record_voice_over") + " " +
        (ativa ? "Voz ativa" : disponivel ? "Usar esta voz" : "Indisponível") + "</button>";
    }

    var navegador = vozesAparelho.filter(function (v) { return v.tipo === "navegador"; });
    var futuras = vozesAparelho.filter(function (v) { return v.tipo === "futura"; });
    var htmlNavegador = navegador.length ? navegador.map(function (v) {
      var id = vozId(v), disponivel = v.disponivel !== false;
      var acao = disponivel
        ? botaoSelecionar(id, vozNome(v), true)
        : v.online
          ? '<button type="button" class="btn btn-primario" data-player-permitir-online>' +
            icone("shield") + " Permitir voz online</button>"
          : botaoSelecionar(id, vozNome(v), false);
      return linhaPlayer({
        id: id, nome: vozNome(v), disponivel: disponivel,
        selos: [[v.online ? "Online" : v.local ? "Local" : "Indisponível"],
          [idiomaVoz(v) || "Português"]],
        detalhe: v.motivo || "Voz do navegador neste aparelho.",
        amostra: disponivel
          ? botaoAmostra('data-player-amostra-navegador="' + esc(id) + '"', vozNome(v)) : "",
        acao: acao
      });
    }).join("") : '<p class="aviso">' + icone("warning") +
      "Este navegador não ofereceu voz em português. As vozes baixáveis do catálogo continuam abaixo.</p>";

    var htmlCatalogo = CatalogoVozes ? CatalogoVozes.CATALOGO
      .map(function (voz) {
      var piper = catalogoPiper.filter(function (v) { return v.id === voz.id; })[0];
      var favorita = settings.vozesFavoritas.indexOf(voz.id) >= 0;
      var genero = voz.genero === "feminina" ? "Feminina"
        : voz.genero === "masculina" ? "Masculina" : "Mista";
      var selos = [[genero],
        [voz.tipo === "leve" ? "Leve offline" : "Expressiva",
          voz.tipo === "leve" ? "selo-leve" : "selo-expressiva"]];
      if (favorita) selos.push(["Favorita"]);
      var detalhe = voz.perfil, amostra = "", acao = "", disponivel = false;
      if (voz.motor === "piper" && piper) {
        disponivel = !!piper.baixada;
        selos.push([piper.baixada ? "Baixada" : "Para baixar"]);
        detalhe += piper.baixada
          ? " Baixada neste aparelho; narra sem internet e o texto não sai daqui."
          : " Baixe uma vez (" + piper.primeiraVezMB + " MB, prefira o Wi-Fi) para ela narrar neste aparelho.";
        amostra = piper.baixada
          ? botaoAmostra('data-neural-previa="' + esc(voz.id) +
              '" data-amostra-src="' + esc(piper.amostra || voz.amostraChave || "") +
              '" data-aquecer-voz="' + esc(voz.id) + '"', voz.nome)
          : botaoAmostra('data-neural-previa="' + esc(voz.id) +
              '" data-amostra-src="' + esc(piper.amostra || voz.amostraChave || "") + '"', voz.nome);
        acao = piper.baixada
          ? botaoSelecionar(voz.id, voz.nome, true)
          : '<button type="button" class="btn btn-primario btn-baixar-compacto" data-player-baixar-voz="' +
            esc(voz.id) + '" aria-label="Baixar e usar a voz ' + esc(voz.nome) + ' (' +
            piper.primeiraVezMB + ' MB)">' + icone("download") + " " +
            piper.primeiraVezMB + " MB</button>";
      } else if (voz.motor === "piper") {
        detalhe += " O motor desta voz não carregou neste navegador agora.";
        amostra = botaoAmostra('data-neural-previa="' + esc(voz.id) +
          '" data-amostra-src="' + esc(voz.amostraChave || "") + '"', voz.nome);
      } else if (voz.motor === "kokoro") {
        var kokoro = kokoroInfo(voz.id);
        if (voz.id === "kokoro:dora") selos.push(["Padrão", "selo-uso"]);
        if (kokoro && kokoro.baixada) {
          disponivel = true;
          selos.push(["Baixada"]);
          detalhe += " Baixada neste aparelho; narra sem internet.";
          amostra = botaoAmostra('data-amostra-nova="' + esc(voz.amostra) +
            '" data-aquecer-voz="' + esc(voz.id) + '"', voz.nome);
          acao = botaoSelecionar(voz.id, voz.nome, true);
        } else if (kokoro && kokoro.disponivel) {
          selos.push(["Para baixar"]);
          detalhe += " Um download só (" + kokoro.primeiraVezMB + " MB, prefira o Wi-Fi) " +
            "libera ela, as vozes leves e as expressivas.";
          amostra = botaoAmostra('data-amostra-nova="' + esc(voz.amostra) + '"', voz.nome);
          acao = '<button type="button" class="btn btn-primario btn-baixar-compacto" data-player-baixar-kokoro="' +
            esc(voz.id) + '" aria-label="Baixar e usar a voz ' + esc(voz.nome) + ' (' +
            kokoro.primeiraVezMB + ' MB)">' + icone("download") + " " +
            kokoro.primeiraVezMB + " MB</button>";
        } else {
          detalhe += " Este navegador não guarda o motor do catálogo; " +
            "use o Chrome/Edge atualizados.";
          amostra = botaoAmostra('data-amostra-nova="' + esc(voz.amostra) + '"', voz.nome);
        }
      } else {
        selos.push(["Só prévia"]);
        detalhe += " Ainda não narra neste aparelho. Para narrar agora, " +
          "use a Dora ou outra voz leve.";
        amostra = botaoAmostra('data-amostra-nova="' + esc(voz.amostra) + '"', voz.nome);
        acao = '<button type="button" class="btn btn-texto" data-favoritar-voz-player="' +
          esc(voz.id) + '" aria-pressed="' + favorita + '">' + icone("star", favorita ? "fill" : "") +
          (favorita ? " Favorita" : " Favoritar") + "</button>";
      }
      (voz.extras || []).forEach(function (extra) {
        amostra += '<button type="button" class="btn btn-contorno btn-extra" data-amostra-nova="' +
          esc(extra.chave) + '" aria-label="Ouvir ' + esc(extra.rotulo) + " de " +
          esc(voz.nome) + '">' + icone("play_arrow") + " " + esc(extra.rotulo) + "</button>";
      });
      return linhaPlayer({
        id: voz.id, nome: voz.nome, disponivel: disponivel, selos: selos,
        detalhe: detalhe, amostra: amostra, acao: acao,
        pendente: (voz.motor === "piper" || voz.motor === "kokoro") && !disponivel,
        statusId: voz.motor === "piper" || voz.motor === "kokoro" ? voz.id : "",
        icone: voz.tipo === "expressiva" ? "graphic_eq" : "record_voice_over"
      });
    }).join("") : '<p class="aviso">' + icone("warning") + "O catálogo de vozes não carregou agora.</p>";

    var onlineRapidas = vozesAparelho.filter(function (v) {
      return v.tipo === "online-rapida";
    });
    var htmlOnline = onlineRapidas.map(function (v) {
      var id = vozId(v), disponivel = v.disponivel !== false;
      return linhaPlayer({
        id: id, nome: vozNome(v), disponivel: disponivel,
        selos: [["Online rápida"], [v.genero || "Português (Brasil)"]],
        detalhe: disponivel
          ? "Processada no servidor e guardada em cache neste aparelho: " +
            "capítulo pré-gerado toca sem internet. Se falhar, continua com a voz local."
          : "Ligue o processamento rápido online para usar: o texto narrado " +
            "é enviado ao servidor e o áudio fica em cache neste aparelho.",
        amostra: disponivel
          ? botaoAmostra('data-amostra-online="' + esc(id) + '"', vozNome(v)) : "",
        acao: disponivel
          ? botaoSelecionar(id, vozNome(v), true)
          : '<button type="button" class="btn btn-primario" data-permitir-rapido="' +
            esc(id) + '" data-nome-voz="' + esc(vozNome(v)) + '">' +
            icone("shield") + " Ligar e usar</button>",
        icone: "speed"
      });
    }).join("");

    var htmlFuturas = futuras.map(function (v) {
      return linhaPlayer({
        id: vozId(v), nome: vozNome(v), disponivel: false,
        selos: [["Em breve"]], detalhe: v.motivo || "Recurso futuro.",
        acao: botaoSelecionar(vozId(v), vozNome(v), false),
        icone: vozId(v) === "voicestudio-clonada" ? "mic" : "record_voice_over"
      });
    }).join("");

    abrirDialogo(
      '<div class="vozes-player-cabeca"><div><h2 id="dialogo-titulo">Voz da narração</h2>' +
      '<p>Só vozes que narram neste aparelho. Ouça a amostra e use a que quiser; ' +
      'a escolha vale para este livro e fica como sua voz padrão.</p></div>' +
      '<button type="button" class="btn-icone" data-fechar aria-label="Fechar lista de vozes">' +
      icone("close") + "</button></div>" +
      '<section class="vozes-player-secao" aria-label="Processamento rápido online">' +
      '<h3>Processamento rápido online</h3>' + htmlOnline + "</section>" +
      '<section class="vozes-player-secao" aria-label="Catálogo de vozes do Audiolivros">' +
      '<h3>Catálogo Audiolivros</h3>' + htmlCatalogo + "</section>" +
      (catalogoDisponivel() ? ""
        : '<section class="vozes-player-secao" aria-label="Vozes do aparelho">' +
          '<h3>Neste aparelho (reserva)</h3>' + htmlNavegador + "</section>"),
      "dialogo-vozes");
    dialogo.scrollTop = rolagem;
    if (focoId) {
      var foco = dialogo.querySelector('[data-player-selecionar-voz="' +
        String(focoId).replace(/"/g, "") + '"]');
      if (foco) foco.focus();
    }

    $$("[data-player-selecionar-voz]", dialogo).forEach(function (b) {
      b.addEventListener("click", async function () {
        await selecionarVozPlayer(b.dataset.playerSelecionarVoz, b.dataset.nomeVoz, contexto);
        menuVozesPlayer(contexto, b.dataset.playerSelecionarVoz);
      });
    });
    $$("[data-permitir-rapido]", dialogo).forEach(function (b) {
      b.addEventListener("click", async function () {
        definirSetting("processamentoRapidoOnline", true);
        vozesCache = null;
        await selecionarVozPlayer(b.dataset.permitirRapido, b.dataset.nomeVoz, contexto);
        toast("Processamento rápido online ligado e voz ativa. O áudio fica em cache aqui.");
        menuVozesPlayer(contexto, b.dataset.permitirRapido);
      });
    });
    $$("[data-amostra-online]", dialogo).forEach(function (b) {
      b.addEventListener("click", async function () {
        if (amostraPreviaBtn === b && amostraPreviaAudio) {
          pararAmostras();
          b.innerHTML = icone("play_arrow") + " Ouvir amostra";
          return;
        }
        if (estadoPlayer().tocando) {
          contexto.previewPausou = true;
          Player.pause();
        }
        pararAmostras();
        var rotulo = b.innerHTML;
        b.disabled = true;
        b.innerHTML = icone("schedule") + " Processando…";
        try {
          var blob = await Voices.amostraOnline(b.dataset.amostraOnline);
          var audio = new Audio(URL.createObjectURL(blob));
          amostraPreviaAudio = audio; amostraPreviaBtn = b;
          b.disabled = false;
          b.innerHTML = icone("pause") + " Pausar amostra";
          audio.onended = function () {
            if (amostraPreviaBtn === b) { amostraPreviaAudio = null; amostraPreviaBtn = null; }
            if (b.isConnected) b.innerHTML = rotulo;
          };
          await audio.play();
        } catch (e) {
          b.disabled = false;
          if (b.isConnected) b.innerHTML = rotulo;
          toast("A voz online não respondeu agora. A voz local continua disponível.");
        }
      });
    });
    $$("[data-player-amostra-navegador]", dialogo).forEach(function (b) {
      b.addEventListener("click", function () {
        var estavaTocando = Player && estadoPlayer().tocando;
        pararAmostras();
        var ok = Voices && Voices.preview
          ? Voices.preview(b.dataset.playerAmostraNavegador, function (msg) { toast(msg); })
          : false;
        if (!ok) toast("Amostra indisponível nesta voz agora.");
        else if (ok === "parada") toast("Amostra parada.");
        else {
          if (estavaTocando || contexto.retomar) contexto.previewPausou = true;
          if (estavaTocando) toast("Narração pausada para você ouvir a amostra.");
        }
      });
    });
    $$("[data-neural-amostra]", dialogo).forEach(function (b) {
      b.addEventListener("click", function () {
        if (estadoPlayer().tocando || contexto.retomar) contexto.previewPausou = true;
        amostraNeural(dialogo, b);
      });
    });
    $$("[data-neural-previa], [data-amostra-nova]", dialogo).forEach(function (b) {
      b.addEventListener("click", function () {
        if (estadoPlayer().tocando || contexto.retomar) contexto.previewPausou = true;
        amostraPrevia(b);
      });
    });
    $$("[data-player-baixar-voz]", dialogo).forEach(function (b) {
      b.addEventListener("click", function () {
        var piper = catalogoPiper.filter(function (v) {
          return v.id === b.dataset.playerBaixarVoz;
        })[0];
        if (!piper) return;
        definirSetting("vozPadrao", piper.id);
        var livroSel = livroTocando();
        if (livroSel) { livroSel.vozId = piper.id; DB.putBook(livroSel).catch(function () {}); }
        pararAmostras();
        contexto.transicao = true;
        dialogoEscVoltar = function () { menuVozesPlayer(contexto); };
        confirmarDownloadVoz(dialogo, piper, {
          voltar: function () { menuVozesPlayer(contexto); },
          antesDeBaixar: async function () {
            dialogoEscVoltar = null;
            contexto.downloadAtivo = piper.id;
            contexto.transicao = false;
            await menuVozesPlayer(contexto);
            return dialogo;
          },
          aoBaixar: async function (v) {
            contexto.downloadAtivo = "";
            if (contexto.naoReabrir) contexto.retomar = false;
            var nome = v.nome.replace(/\s*\(neural\)\s*$/i, "");
            await selecionarVozPlayer(v.id, nome, contexto);
            toast("Voz " + nome + " baixada e ativa.");
            if (contexto.naoReabrir) { contexto.naoReabrir = false; return; }
            menuVozesPlayer(contexto, v.id);
          },
          aoErro: function () {
            contexto.downloadAtivo = "";
            if (contexto.naoReabrir) { contexto.naoReabrir = false; return; }
            menuVozesPlayer(contexto);
          }
        });
      });
    });
    $$("[data-player-baixar-kokoro]", dialogo).forEach(function (b) {
      b.addEventListener("click", function () {
        var vozId = b.dataset.playerBaixarKokoro;
        var voz = CatalogoVozes.CATALOGO.filter(function (v) {
          return v.id === vozId;
        })[0];
        definirSetting("vozPadrao", vozId);
        var livroSelK = livroTocando();
        if (livroSelK) { livroSelK.vozId = vozId; DB.putBook(livroSelK).catch(function () {}); }
        pararAmostras();
        contexto.transicao = true;
        dialogoEscVoltar = function () { menuVozesPlayer(contexto); };
        confirmarDownloadKokoro(dialogo, vozId, {
          voltar: function () { menuVozesPlayer(contexto); },
          antesDeBaixar: async function () {
            dialogoEscVoltar = null;
            contexto.downloadAtivo = vozId;
            contexto.transicao = false;
            await menuVozesPlayer(contexto);
            return dialogo;
          },
          aoBaixar: async function () {
            contexto.downloadAtivo = "";
            if (contexto.naoReabrir) contexto.retomar = false;
            await selecionarVozPlayer(vozId, voz ? voz.nome : "Dora Clara", contexto);
            toast("Vozes baixadas e " + (voz ? voz.nome : "Dora Clara") + " ativa.");
            if (contexto.naoReabrir) { contexto.naoReabrir = false; return; }
            menuVozesPlayer(contexto, vozId);
          },
          aoErro: function () {
            contexto.downloadAtivo = "";
            if (contexto.naoReabrir) { contexto.naoReabrir = false; return; }
            menuVozesPlayer(contexto);
          }
        });
      });
    });
    $$("[data-favoritar-voz-player]", dialogo).forEach(function (b) {
      b.addEventListener("click", function () {
        var id = b.dataset.favoritarVozPlayer, favs = settings.vozesFavoritas;
        var era = favs.indexOf(id) >= 0;
        settings.vozesFavoritas = era
          ? favs.filter(function (x) { return x !== id; }) : favs.concat(id);
        salvarSettings();
        toast(era ? "Removida das favoritas." : "Voz favoritada.");
        menuVozesPlayer(contexto);
      });
    });
    $$("[data-player-permitir-online]", dialogo).forEach(function (permitir) {
    permitir.addEventListener("click", function () {
      contexto.transicao = true;
      dialogoEscVoltar = function () { menuVozesPlayer(contexto); };
      abrirDialogo('<h2 id="dialogo-titulo">Permitir voz online?</h2>' +
        '<p>Com a voz online, o texto narrado pode ser enviado ao fornecedor da voz. ' +
        'Desligado, só vozes locais do aparelho são usadas.</p>' +
        '<div class="acoes"><button type="button" class="btn btn-texto" id="dlg-voz-online-voltar">Agora não</button>' +
        '<button type="button" class="btn btn-primario" id="dlg-voz-online-permitir">' +
        icone("shield") + " Permitir</button></div>", "dialogo-vozes");
      $("#dlg-voz-online-voltar").addEventListener("click", function () {
        dialogoEscVoltar = null;
        fecharDialogo();
        setTimeout(function () { menuVozesPlayer(contexto); }, 0);
      });
      $("#dlg-voz-online-permitir").addEventListener("click", function () {
        dialogoEscVoltar = null;
        definirSetting("vozOnlinePermitida", true);
        vozesCache = null;
        fecharDialogo();
        toast("Voz online permitida. Agora ela pode ser selecionada.");
        setTimeout(function () { menuVozesPlayer(contexto); }, 0);
      });
    });
    });
  }

  function ligarRadiogroupSetas(grupo) {
    grupo = grupo || $("#dialogo [role='radiogroup']");
    if (!grupo) return;
    var botoes = $$("[role='radio']", grupo);
    var algumMarcado = botoes.some(function (b) {
      return b.getAttribute("aria-checked") === "true";
    });
    botoes.forEach(function (b, i) {
      b.tabIndex = (b.getAttribute("aria-checked") === "true" ||
        (!algumMarcado && i === 0)) ? 0 : -1;
      b.addEventListener("keydown", function (e) {
        var delta = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1
          : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
        if (!delta) return;
        e.preventDefault();
        var proximo = botoes[(i + delta + botoes.length) % botoes.length];
        botoes.forEach(function (x) { x.tabIndex = -1; });
        proximo.tabIndex = 0;
        proximo.focus();
      });
    });
  }
  function menuVelocidade() {
    var atual = Number(estadoPlayer().velocidade || 1);
    abrirDialogo("<h2>Velocidade</h2><div class=\"menu-opcoes\" role=\"radiogroup\" aria-label=\"Velocidade\">" +
      [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5].map(function (v) {
        return '<button type="button" role="radio" aria-checked="' + (Math.abs(atual - v) < 0.01) +
          '" data-velocidade="' + v + '">' + icone("speed") + String(v).replace(".", ",") + "×</button>";
      }).join("") + "</div>");
    ligarRadiogroupSetas();
    $$("[data-velocidade]").forEach(function (b) {
      b.addEventListener("click", async function () {
        var v = Number(b.dataset.velocidade);
        Player.setSpeed(v);
        var l = livroTocando();
        if (l) { l.velocidade = v; try { await DB.putBook(l); } catch (e) { /* ok */ } }
        fecharDialogo();
      });
    });
  }
  function menuSono() {
    var st = estadoPlayer();
    abrirDialogo("<h2>Timer de sono</h2><p>A narração pausa sozinha quando o tempo acabar.</p>" +
      '<div class="menu-opcoes" role="radiogroup" aria-label="Timer de sono">' +
      [[0, "Desligado"], [5, "5 minutos"], [10, "10 minutos"], [15, "15 minutos"],
       [30, "30 minutos"], [45, "45 minutos"], [60, "1 hora"], [-1, "Fim do capítulo"]]
        .map(function (o) {
          var marcado = o[0] === -1 ? !!st.sonoFimCapitulo
            : o[0] === 0 ? !(st.sonoFimCapitulo || st.sonoRestanteMs)
            : !!st.sonoRestanteMs &&
              Math.abs(Math.ceil(st.sonoRestanteMs / 60000) - o[0]) <= 1;
          return '<button type="button" role="radio" aria-checked="' + marcado +
            '" data-sono="' + o[0] + '">' + icone("bedtime") + o[1] + "</button>";
        }).join("") + "</div>");
    ligarRadiogroupSetas();
    $$("[data-sono]").forEach(function (b) {
      b.addEventListener("click", function () {
        var v = Number(b.dataset.sono);
        Player.setSleep(v === 0 ? null : v);
        fecharDialogo();
        toast(v === 0 ? "Timer de sono desligado."
          : v === -1 ? "Vai pausar no fim do capítulo."
          : "Vai pausar em " + v + " minutos. Boa noite!");
      });
    });
  }
  async function dialogoMarcador() {
    var st = estadoPlayer(), l = livroTocando();
    if (!l) return;
    if (!capitulosPlayer) {
      try { capitulosPlayer = (await DB.getChapters(l.id)) || []; } catch (e) { capitulosPlayer = []; }
    }
    var cap = capitulosPlayer[st.capitulo || 0];
    var trecho = cap && cap.frases ? (cap.frases[st.frase || 0] || "") : "";
    abrirDialogo("<h2>Marcar este trecho</h2>" +
      (trecho ? '<p class="trecho" style="font-style:italic">“' + esc(trecho) + '”</p>' : "") +
      '<label class="campo">Nota (opcional)<input id="marcador-nota" placeholder="Ex.: parte importante"></label>' +
      '<div class="acoes"><button type="button" class="btn btn-texto" data-fechar>Cancelar</button>' +
      '<button type="button" class="btn btn-primario" id="dlg-marcar">' + icone("bookmark_add") + " Marcar</button></div>");
    $("#marcador-nota").focus();
    $("#dlg-marcar").addEventListener("click", async function () {
      await DB.addBookmark({
        livroId: l.id,
        capitulo: st.capitulo || 0, frase: st.frase || 0,
        nota: $("#marcador-nota").value.trim(), trecho: trecho, criadoEm: Date.now()
      });
      fecharDialogo();
      toast("Trecho marcado.");
    });
  }

  /* ---------------- mini-player ----------------
     Não remonta a cada segundo (o timer de sono emite 1x/s): se a
     estrutura é a mesma, atualiza só progresso/ícone/textos, sem
     perder foco nem reiniciar animação. */
  var miniAssinatura = null;
  function renderMiniPlayer() {
    var st = estadoPlayer(), el = $("#mini-player");
    var temLivro = st.bookId != null;
    document.body.classList.toggle("sem-mini", !temLivro);
    if (!temLivro) { el.hidden = true; el.innerHTML = ""; miniAssinatura = null; return; }
    var l = livroTocando();
    var capa = st.capaUrl || capaUrl(l);
    var passoV = Number(settings.passoVoltar) || 15, passoA = Number(settings.passoAvancar) || 15;
    var prog = st.totalFrases ? ((st.frase || 0) + 1) / st.totalFrases : 0;
    var assinatura = [st.bookId, st.titulo, st.capitulo, st.capituloTitulo,
      capa || "", passoV, passoA].join("|");
    if (!el.hidden && miniAssinatura === assinatura && el.firstChild) {
      var barra = $(".mini-progresso i", el);
      if (barra) barra.style.width = Math.round(prog * 100) + "%";
      var play = $("#mini-play", el);
      if (play) {
        var rotulo = st.tocando ? "Pausar" : "Tocar";
        if (play.getAttribute("aria-label") !== rotulo) {
          play.setAttribute("aria-label", rotulo);
          play.innerHTML = icone(st.tocando ? "pause" : "play_arrow", "fill");
        }
      }
      var subMini = $(".mini-info span", el);
      if (subMini) {
        var textoSub = st.gerando ? statusVozPlayer(st)
          : (st.capituloTitulo || "Capítulo " + ((st.capitulo || 0) + 1));
        if (subMini.textContent !== textoSub) subMini.textContent = textoSub;
      }
      var vel = $("#mini-velocidade", el);
      if (vel) vel.textContent = String(Number(st.velocidade || 1)).replace(".", ",") + "×";
      var sonoBtn = $("#mini-sono", el);
      if (sonoBtn) {
        var sonoTxt = st.sonoRestanteMs ? Math.ceil(st.sonoRestanteMs / 60000) + "m" : "";
        var small = $("small", sonoBtn);
        if (sonoTxt && !small) sonoBtn.innerHTML = icone("bedtime") + "<small>" + sonoTxt + "</small>";
        else if (sonoTxt && small) small.textContent = sonoTxt;
        else if (!sonoTxt && small) sonoBtn.innerHTML = icone("bedtime");
      }
      return;
    }
    miniAssinatura = assinatura;
    el.hidden = false;
    el.innerHTML =
      '<div class="mini-progresso" aria-hidden="true"><i style="width:' + Math.round(prog * 100) + '%"></i></div>' +
      '<div class="mini-inner">' +
      '<button type="button" class="mini-capa" id="mini-abrir-capa" aria-label="Abrir player">' +
      capaHtml(l || { titulo: st.titulo, capaUrl: capa }) + "</button>" +
      '<button type="button" class="mini-info" id="mini-abrir"><b>' + esc(st.titulo || (l && l.titulo) || "") +
      "</b><span>" + esc(st.gerando ? statusVozPlayer(st)
        : (st.capituloTitulo || "Capítulo " + ((st.capitulo || 0) + 1))) + "</span></button>" +
      '<button type="button" class="mini-btn mini-ocultar-celular" id="mini-voltar" aria-label="Voltar ' + passoV + ' segundos">' +
      icone("replay") + "<small>" + passoV + "</small></button>" +
      '<button type="button" class="mini-btn mini-play" id="mini-play" aria-label="' +
      (st.tocando ? "Pausar" : "Tocar") + '">' + icone(st.tocando ? "pause" : "play_arrow", "fill") + "</button>" +
      '<button type="button" class="mini-btn mini-ocultar-celular" id="mini-avancar" aria-label="Avançar ' + passoA + ' segundos">' +
      icone("replay") + "<small>" + passoA + "</small></button>" +
      '<button type="button" class="mini-chip mini-ocultar-celular" id="mini-velocidade" aria-label="Velocidade">' +
      String(Number(st.velocidade || 1)).replace(".", ",") + "×</button>" +
      '<button type="button" class="mini-btn" id="mini-sono" aria-label="Timer de sono">' + icone("bedtime") +
      (st.sonoRestanteMs ? "<small>" + Math.ceil(st.sonoRestanteMs / 60000) + "m</small>" : "") + "</button>" +
      '<button type="button" class="mini-btn mini-ocultar-celular" id="mini-marcar" aria-label="Marcar trecho">' +
      icone("bookmark_add") + "</button></div>";
    var av = $("#mini-avancar .msr");
    if (av) av.style.transform = "scaleX(-1)";
    $("#mini-abrir").addEventListener("click", abrirPlayer);
    $("#mini-abrir-capa").addEventListener("click", abrirPlayer);
    $("#mini-play").addEventListener("click", function () { Player.toggle(); });
    $("#mini-voltar").addEventListener("click", function () { Player.skip(-passoV); });
    $("#mini-avancar").addEventListener("click", function () { Player.skip(passoA); });
    $("#mini-velocidade").addEventListener("click", menuVelocidade);
    $("#mini-sono").addEventListener("click", menuSono);
    $("#mini-marcar").addEventListener("click", dialogoMarcador);
  }

  /* ---------------- estado do player -> interface ---------------- */
  var ultimoCapituloPlayer = null, ultimoLivroPlayer = null;
  function aoMudarPlayer(st) {
    st = st || estadoPlayer();
    renderMiniPlayer();
    aoMudarPreparacao(st);
    // cor da capa no site todo só enquanto toca; parou, volta ao índigo/violeta
    if (st.tocando && settings.corDaCapa) {
      var l = livroTocando();
      aplicarCorCapa(st.capaUrl || capaUrl(l));
    } else {
      limparCorCapa();
    }
    if (playerAberto) {
      if (String(st.bookId) !== String(ultimoLivroPlayer) ||
          (st.capitulo || 0) !== ultimoCapituloPlayer) {
        if (String(st.bookId) !== String(ultimoLivroPlayer)) capitulosPlayer = null;
        ultimoLivroPlayer = st.bookId;
        ultimoCapituloPlayer = st.capitulo || 0;
        renderPlayer();
      } else {
        atualizarPlayerLeve();
      }
    }
    // o player.js já grava capituloAtual/fraseAtual/status; espelha em memória
    var livro = livroTocando();
    if (livro && st.bookId != null) {
      livro.capituloAtual = st.capitulo || 0;
      livro.fraseAtual = st.frase || 0;
      livro.ultimoPlay = Date.now();
      if (statusLivro(livro) === "quero-ouvir") livro.status = "OUVINDO";
    }
  }

  /* ---------------- eventos globais ---------------- */
  function ligarEventos() {
    // Capa que não carrega vira placeholder (delegação; nada de
    // onerror inline, que a CSP bloqueia).
    document.addEventListener("error", function (e) {
      var img = e.target;
      if (!img || img.tagName !== "IMG" || !img.hasAttribute("data-capa-img")) return;
      var span = document.createElement("span");
      span.className = "capa-placeholder";
      span.innerHTML = icone("auto_stories") +
        '<span class="iniciais">' + esc(img.getAttribute("data-iniciais") || "") + "</span>";
      img.replaceWith(span);
    }, true);
    document.addEventListener("click", function (e) {
      var nav = e.target.closest("[data-nav]");
      if (nav) { navegar(nav.dataset.nav); return; }
      var acao = e.target.closest("[data-acao]");
      if (acao && acao.dataset.acao === "importar") { importacao = null; navegar("importar"); return; }
      var card = e.target.closest("[data-livro]");
      if (card) { navegar("detalhe", card.dataset.livro); return; }
      var rolar = e.target.closest("[data-rolar]");
      if (rolar) {
        var trilho = document.getElementById("trilho-" + rolar.dataset.trilho);
        if (trilho) trilho.scrollBy({
          left: Number(rolar.dataset.rolar) * trilho.clientWidth * 0.82,
          behavior: settings.reduzirAnimacoes || settings.animacoes === false ? "auto" : "smooth"
        });
        return;
      }
      var mais = e.target.closest("[data-mais]");
      if (mais) {
        var chave = mais.dataset.mais;
        limitePrateleira[chave] = (limitePrateleira[chave] || paginaTamanho()) + paginaTamanho();
        renderBiblioteca($("#conteudo"));
        return;
      }
      // ripple simples nos botões
      var btn = e.target.closest(".btn,.btn-icone,.chip,.mini-btn,.play-gigante");
      if (btn && !settings.reduzirAnimacoes && settings.animacoes !== false) {
        var r = btn.getBoundingClientRect(), d = Math.max(r.width, r.height);
        var span = document.createElement("span");
        span.className = "ripple";
        span.style.width = span.style.height = d + "px";
        span.style.left = (e.clientX - r.left - d / 2) + "px";
        span.style.top = (e.clientY - r.top - d / 2) + "px";
        btn.appendChild(span);
        setTimeout(function () { span.remove(); }, 600);
      }
    });
    $("#btn-modo-teste").addEventListener("click", function () {
      definirFotoLocal(null);
      if (DB) DB.deleteProfilePhoto().catch(function () {});
      entrar({ nome: "", email: "", foto: "", fotoGoogle: "", bio: "", cidade: "",
        nascimento: "", fotoOrigem: "", fotoDriveId: "", fotoDrivePendente: "", fotoForma: "circulo", expiraEm: 0, userId: "", provedor: "", teste: true });
      toast("Sem conta: seus dados ficam só neste navegador.");
    });
    $("#input-arquivo").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (f) processarArquivo(f);
    });
    $("#input-foto").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (f) abrirEditorFoto(f);
    });
    $("#input-backup").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = "";
      if (f) importarBackup(f);
    });
    $("#input-pacote-colab").addEventListener("change", async function (e) {
      var arquivo = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!arquivo) return;
      try {
        var zip = new A.ZipReader(await arquivo.arrayBuffer());
        var manifestoTxt = await zip.readText("manifesto.json", 32 * 1024 * 1024);
        if (!manifestoTxt) throw new Error("O pacote não tem manifesto.json.");
        var manifesto = JSON.parse(manifestoTxt);
        var r = await Player.importarPacoteColab(manifesto, function (nome) {
          return zip.read(nome, 16 * 1024 * 1024);
        }, function (feitos, total) {
          var st = $("#colab-status");
          if (st) st.textContent = "Importando áudio… " + feitos + "/" + total;
        });
        toast(r.importados + " frases importadas para o cache" +
          (r.recusados ? " (" + r.recusados + " recusada(s))" : "") +
          ". Selecione a voz expressiva no player e ouça em qualquer velocidade, offline.");
        var st2 = $("#colab-status");
        if (st2) st2.textContent = "Pacote importado: " + r.importados +
          " frases no cache deste aparelho.";
      } catch (err) {
        toast(erroAmigavel(err, "Não consegui importar esse pacote."));
      }
    });
    $("#input-original").addEventListener("change", async function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = "";
      var livro = livroPorId(livroAnexarOriginalId);
      livroAnexarOriginalId = null;
      if (!f || !livro) return;
      try {
        toast("Conferindo o arquivo…");
        var parsed = await Importer.parseFile(f);
        var tituloArquivo = fold(parsed.titulo || "");
        var tituloLivro = fold(livro.titulo || "");
        var pareceOutro = tituloArquivo && tituloLivro &&
          tituloArquivo.indexOf(tituloLivro) < 0 && tituloLivro.indexOf(tituloArquivo) < 0;
        if (pareceOutro) {
          var escolhaAnexar = await dialogoEscolha(
            "<h2>Parece outro livro</h2>" +
            "<p>O arquivo se chama “" + esc(parsed.titulo) + "” e este livro é “" +
            esc(livro.titulo) + "”. Anexar mesmo assim como original dele?</p>" +
            '<div class="acoes"><button type="button" class="btn btn-texto" id="anexar-nao">Cancelar</button>' +
            '<button type="button" class="btn btn-primario" id="anexar-sim">Anexar mesmo assim</button></div>',
            [["#anexar-nao", "cancelar"], ["#anexar-sim", "sim"]]);
          if (escolhaAnexar !== "sim") return;
        }
        var guardou = await guardarOriginal(livro.id, f);
        if (guardou) toast("Arquivo original anexado. Já dá para fazer backup no Drive.");
        if (vista === "detalhe") renderDetalhe($("#conteudo"));
      } catch (erro) {
        toast(erro && erro.message ? erro.message : "Não consegui anexar esse arquivo.");
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && playerAberto && !$("#dialogo").open) fecharPlayer();
      var digitando = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName || "");
      var focoInterativo = document.activeElement &&
        document.activeElement.closest &&
        document.activeElement.closest("button, a, [role='radio'], [role='tab'], [tabindex]");
      if (e.code === "Space" && !digitando && !focoInterativo &&
          !$("#app").hidden && estadoPlayer().bookId != null &&
          !$("#dialogo").open) {
        e.preventDefault();
        Player.toggle();
      }
    });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () {
      if (String(settings.tema || "SISTEMA").toUpperCase() === "SISTEMA") aplicarSettings();
    });
    var timerResize;
    window.addEventListener("resize", function () {
      clearTimeout(timerResize);
      timerResize = setTimeout(function () {
        if (vista === "biblioteca" && !$("#app").hidden) renderBiblioteca($("#conteudo"));
      }, 350);
    });
  }

  /* ---------------- início ---------------- */
  async function iniciar() {
    carregarSettings();
    aplicarSettings();
    ligarEventos();
    ligarLogin();
    if (PiperVoices) PiperVoices.refresh().catch(function () {});
    if (KokoroVoices && KokoroVoices.refresh) KokoroVoices.refresh().catch(function () {});
    if (Conta) {
      Conta.onChange(function (estado) {
        if (estado.evento === "recuperacao") { dialogoNovaSenha(); return; }
        if (estado.evento === "sync-outro-dono" && vista === "perfil") {
          renderPerfil($("#conteudo"));
        }
        if ((estado.evento === "entrou" || estado.evento === "INITIAL_SESSION") &&
            estado.user && !$("#tela-login").hidden && Conta.perfil()) {
          entrarComPerfil(Conta.perfil());
          renderMiniPlayer();
          return;
        }
        if (estado.evento === "saiu" && conta().userId) {
          settings.conta = Object.assign({}, conta(), contaLimpa());
          salvarSettings();
          definirFotoLocal(null);
          if (DB) DB.deleteProfilePhoto().catch(function () {});
          if (vista === "perfil") renderPerfil($("#conteudo"));
        }
      });
    }
    document.body.classList.add("sem-mini");
    var skip = $(".skip-link");
    if (skip) {
      skip.addEventListener("click", function () {
        skip.setAttribute("href", $("#app").hidden ? "#login-titulo" : "#conteudo");
      });
    }
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && !$("#app").hidden &&
          !(Player && Player.state && Player.state.tocando)) {
        aquecerVozEmFundo();
      }
    });
    if (DB && DB.open) { try { await DB.open(); } catch (e) { /* allBooks avisa */ } }
    await recarregarLivros();
    if (Player && Player.init) Player.init({
      onState: aoMudarPlayer,
      onError: function (msg) { toast(msg); },
      onPerguntarSecao: perguntarSecao,
      onSecaoPulada: function (info) {
        // Nunca silêncio, sem empilhar toast: junta os pulos de uma
        // mesma sequência (créditos + sumário + prefácio) num aviso
        // só. Com o player aberto, o banner dele já mostra a última
        // seção pulada com "ouvir mesmo assim".
        filaSecoesPuladas.push(info);
        if (timerSecoesPuladas) clearTimeout(timerSecoesPuladas);
        timerSecoesPuladas = setTimeout(function () {
          timerSecoesPuladas = null;
          var puladas = filaSecoesPuladas;
          filaSecoesPuladas = [];
          if (playerAberto || !puladas.length) return;
          toast(puladas.length === 1
            ? "Pulei “" + puladas[0].titulo + "” (" + puladas[0].rotulo +
              " · " + puladas[0].confianca + "% de confiança). Está na " +
              "lista de capítulos para ouvir mesmo assim."
            : "Pulei " + puladas.map(function (p) {
                return "“" + p.titulo + "”";
              }).join(", ") + " (seções fora da história). Estão na " +
              "lista de capítulos para ouvir mesmo assim.");
        }, 700);
      }
    });
    // Vozes podem chegar tarde (voiceschanged): limpa o cache e, se
    // a tela de Vozes estiver aberta e a lista mudou de verdade,
    // atualiza a lista sem o usuário recarregar a página.
    if (Voices && Voices.onChange) {
      Voices.onChange(function (lista) {
        var assinatura = assinaturaVozes(lista);
        if (assinatura === vozesAssinatura) return;
        vozesAssinatura = assinatura;
        vozesCache = null;
        if (vista !== "vozes") return;
        clearTimeout(vozesTimer);
        vozesTimer = setTimeout(function () {
          if (vista === "vozes" && !$("#app").hidden) renderVozes($("#conteudo"));
        }, 300);
      });
    }
    var c0 = conta();
    // Conta própria: sessão restaurada pelo serviço de conta.
    if (Conta && Conta.ativo() && !c0.teste) {
      // Rede pendurada/serviço pausado não segura a abertura:
      // 4s e segue para login/sem-conta.
      var perfil = await Promise.race([
        Conta.init(),
        new Promise(function (r) { setTimeout(function () { r(null); }, 4000); })
      ]);
      if (perfil) {
        entrarComPerfil(perfil);
        renderMiniPlayer();
        return;
      }
      /* Sem perfil no teto de tempo NÃO apaga a conta salva: pode
         ser só rede lenta; o onChange entra quando a sessão vier.
         A tela de login/sem-conta aparece já, sem prender. */
    }
    // Sessão Google (modo de teste) só vale até o exp do JWT.
    var sessaoValida = c0.logado && (c0.teste ||
      (Number(c0.expiraEm) && Number(c0.expiraEm) > Date.now()));
    if (sessaoValida) {
      $("#tela-login").hidden = true;
      $("#app").hidden = false;
      atualizarAvatar();
      carregarFotoLocal();
      navegar("biblioteca");
      renderMiniPlayer();
      aquecerVozEmFundo();
    } else {
      if (c0.logado && !c0.teste) {
        settings.conta = Object.assign({}, c0, contaLimpa());
        if (DB) DB.deleteProfilePhoto().catch(function () {});
        salvarSettings();
        $("#tela-login").hidden = false;
        prepararLogin("Sua sessão do Google expirou. Entre de novo para continuar.");
      } else {
        $("#tela-login").hidden = false;
        prepararLogin();
      }
    }
  }
  if (document.readyState === "loading")
    document.addEventListener("DOMContentLoaded", iniciar);
  else iniciar();
})();
