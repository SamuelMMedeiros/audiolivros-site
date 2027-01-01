/* Audiolivros — catálogo completo de vozes (14) e filtro puro.
 *
 * Três famílias, com ação honesta para cada uma (a tela decide o
 * botão a partir de `motor`):
 * - piper: leve offline, já baixa e narra neste aparelho
 *   (download/uso em js/tts-piper.js; amostra prévia em base64 em
 *   js/amostras-vozes.js, chave em `amostraChave`).
 * - kokoro: leve offline no aparelho (Dora é a padrão) — um
 *   download compartilhado libera as cinco (js/tts-kokoro.js).
 * - expressivas: perfis utilizáveis no motor leve do aparelho
 *   (misturas de estilo pt-BR); narram de verdade, selecionáveis.
 *   As amostras originais Qwen/Vox seguem como referência de timbre.
 *
 * Amostras reais (MP3 em base64) em js/amostras-novas.js, carregado
 * sob demanda ao abrir a tela de Vozes; `amostra`/`chave` são as
 * chaves desse arquivo (nomes originais dos mp3). A Dora tem três
 * estilos reais distintos (calma/animada/suspense) e um diálogo com
 * o Alex; as expressivas têm UMA amostra cada (mais o diálogo
 * Sofia + Nicolau) — nenhum estilo fingido. Vozes sintéticas,
 * nenhum clone de ninguém. Licenças: Piper como creditado na tela;
 * Kokoro Apache-2.0; Qwen3-TTS VoiceDesign Apache-2.0.
 *
 * A lógica do filtro é pura (sem DOM) e testável em Node:
 * filtrar(catalogo, {busca, filtros, favoritas, baixadas}) e
 * contagens(catalogo, estado). Chips combinam entre si (E) e com a
 * busca; "todas" é o estado sem chip nenhum. */
(function (raiz, fabrica) {
  "use strict";
  var api = fabrica();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (raiz) raiz.AudiolivrosCatalogoVozes = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var CATALOGO = [
    /* ---- Kokoro: leves offline no aparelho (download compartilhado) ---- */
    { id: "kokoro:dora", nome: "Dora Clara", genero: "feminina", tipo: "leve",
      motor: "kokoro", amostra: "kokoro-pf-dora",
      perfil: "Feminina clara e acolhedora, com estilos de leitura.",
      extras: [
        { rotulo: "Calma", chave: "kokoro-pf-dora-calma" },
        { rotulo: "Animada", chave: "kokoro-pf-dora-animada" },
        { rotulo: "Suspense", chave: "kokoro-pf-dora-suspense" },
        { rotulo: "Diálogo com Alex",
          chave: "kokoro-dialogo-dora-alex-dialogo" }
      ] },
    { id: "kokoro:alex", nome: "Alex Narrador", genero: "masculina", tipo: "leve",
      motor: "kokoro", amostra: "kokoro-pm-alex",
      perfil: "Masculina de narrador, estável para livros longos." },
    { id: "kokoro:contador", nome: "Contador Grave", genero: "masculina",
      tipo: "leve", motor: "kokoro",
      amostra: "kokoro-pm-santa",
      perfil: "Grave e pausada, jeito de contador de histórias." },
    { id: "kokoro:mistura", nome: "Mistura Dora + Alex", genero: "mista",
      tipo: "leve", motor: "kokoro",
      amostra: "kokoro-mistura-dora-alex",
      perfil: "Mistura das vozes da Dora e do Alex numa só." },
    { id: "kokoro:dora-personalizada", nome: "Dora Personalizada",
      genero: "feminina", tipo: "leve", motor: "kokoro",
      amostra: "kokoro-pf-dora-personalizada",
      perfil: "Variação da Dora com um toque do Alex, um pouco mais íntima." },

    /* ---- Piper: leves offline, baixam e narram no aparelho ---- */
    { id: "piper:cadu", nome: "Cadu", genero: "masculina", tipo: "leve",
      motor: "piper", amostraChave: "cadu",
      perfil: "Clara e direta, boa para ouvir por horas." },
    { id: "piper:faber", nome: "Faber", genero: "masculina", tipo: "leve",
      motor: "piper", amostraChave: "faber",
      perfil: "Conhecida dos leitores abertos, tom firme." },
    { id: "piper:jeff", nome: "Jeff Leve", genero: "masculina", tipo: "leve",
      motor: "piper", amostraChave: "jeff",
      perfil: "Tom de conversa, leve e próximo." },
    { id: "piper:edresson", nome: "Edresson Direto", genero: "masculina",
      tipo: "leve", motor: "piper", amostraChave: "edresson",
      perfil: "Direta e objetiva, sem rodeio." },

    /* ---- Qwen: expressivas, narração gerada em lote ---- */
    { id: "qwen:sofia", nome: "Sofia Expressiva", genero: "feminina",
      tipo: "expressiva", motor: "kokoro",
      amostra: "qwen-criada-sofia-expressiva-calma",
      perfil: "Expressiva e calorosa, com emoção na leitura.",
      extras: [
        { rotulo: "Diálogo com Nicolau",
          chave: "qwen-dialogo-sofia-nicolau-dialogo" }
      ] },
    { id: "qwen:nicolau", nome: "Nicolau Calmo", genero: "masculina",
      tipo: "expressiva", motor: "kokoro",
      amostra: "qwen-criada-nicolau-calmo-calma",
      perfil: "Calma e profunda, boa para ouvir à noite." },
    { id: "qwen:rafael", nome: "Rafael Cinematográfico", genero: "masculina",
      tipo: "expressiva", motor: "kokoro",
      amostra: "qwen-criada-rafael-cinematografico-calma",
      perfil: "Presença de cinema, grave e dramática na medida." },

    /* ---- VoxCPM2: expressivas criadas por descrição, em lote ---- */
    { id: "vox:marina", nome: "Marina Expressiva", genero: "feminina",
      tipo: "expressiva", motor: "kokoro",
      amostra: "marina-vox-frase-comparacao",
      perfil: "Voz quente criada por descrição, com emoção no diálogo.",
      extras: [
        { rotulo: "Diálogo com emoção",
          chave: "marina-vox-dialogo-emocao" }
      ] },
    { id: "vox:rafael", nome: "Rafael Expressivo", genero: "masculina",
      tipo: "expressiva", motor: "kokoro",
      amostra: "rafael-vox-frase-comparacao",
      perfil: "Voz criada por descrição, presença e emoção na leitura.",
      extras: [
        { rotulo: "Diálogo com emoção",
          chave: "rafael-vox-dialogo-emocao" }
      ] }
  ];

  var FILTROS = [
    { id: "todas", rotulo: "Todas" },
    { id: "femininas", rotulo: "Femininas" },
    { id: "masculinas", rotulo: "Masculinas" },
    { id: "leves", rotulo: "Leves offline" },
    { id: "expressivas", rotulo: "Expressivas" },
    { id: "baixadas", rotulo: "Baixadas" },
    { id: "favoritas", rotulo: "Favoritas" }
  ];

  function fold(s) {
    return String(s == null ? "" : s).normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  }

  function conjunto(lista) {
    var c = {};
    (Array.isArray(lista) ? lista : []).forEach(function (id) { c[String(id)] = true; });
    return c;
  }

  /* Um chip casa com a voz? "todas" casa com tudo (é a ausência de
     filtro). Baixadas/favoritas dependem do estado da pessoa. */
  function casaChip(voz, chip, favoritas, baixadas) {
    if (chip === "todas") return true;
    if (chip === "femininas") return voz.genero === "feminina";
    if (chip === "masculinas") return voz.genero === "masculina";
    if (chip === "leves") return voz.tipo === "leve";
    if (chip === "expressivas") return voz.tipo === "expressiva";
    if (chip === "baixadas") return !!baixadas[voz.id];
    if (chip === "favoritas") return !!favoritas[voz.id];
    return true; // chip desconhecido (salvo antigo) não esconde nada
  }

  function casaBusca(voz, buscaDobrada) {
    if (!buscaDobrada) return true;
    var alvo = fold(voz.nome + " " + voz.perfil + " " + voz.genero + " " +
      (voz.tipo === "leve" ? "leve offline" : "expressiva") + " " + voz.motor);
    return buscaDobrada.split(/\s+/).every(function (termo) {
      return alvo.indexOf(termo) >= 0;
    });
  }

  /* estado: {busca, filtros:[chips], favoritas:[ids], baixadas:[ids]}.
     Chips combinam com E entre si e com a busca. Sem chip (ou só
     "todas") e sem busca: catálogo inteiro, nenhuma voz escondida. */
  function filtrar(catalogo, estado) {
    estado = estado || {};
    var favoritas = conjunto(estado.favoritas);
    var baixadas = conjunto(estado.baixadas);
    var chips = (Array.isArray(estado.filtros) ? estado.filtros : [])
      .filter(function (c) { return c && c !== "todas"; });
    var busca = fold(estado.busca);
    return (catalogo || []).filter(function (voz) {
      return casaBusca(voz, busca) && chips.every(function (chip) {
        return casaChip(voz, chip, favoritas, baixadas);
      });
    });
  }

  /* Contagem de cada chip sobre o catálogo inteiro (não sobre o
     resultado atual), para a pessoa saber o tamanho de cada grupo. */
  function contagens(catalogo, estado) {
    estado = estado || {};
    var favoritas = conjunto(estado.favoritas);
    var baixadas = conjunto(estado.baixadas);
    var saida = {};
    FILTROS.forEach(function (f) {
      saida[f.id] = (catalogo || []).filter(function (voz) {
        return casaChip(voz, f.id, favoritas, baixadas);
      }).length;
    });
    return saida;
  }

  /* Estado salvo (localStorage/settings) -> estado seguro. */
  function normalizarEstado(salvo) {
    var validos = {};
    FILTROS.forEach(function (f) { validos[f.id] = true; });
    var filtros = (salvo && Array.isArray(salvo.filtros) ? salvo.filtros : [])
      .filter(function (c) { return validos[c] && c !== "todas"; });
    var unicos = filtros.filter(function (c, i) { return filtros.indexOf(c) === i; });
    // Genero/tipo conflitantes salvos (femininas+masculinas) nunca
    // casam: fica o primeiro de cada dimensao.
    [["femininas", "masculinas"], ["leves", "expressivas"]].forEach(function (par) {
      if (unicos.indexOf(par[0]) >= 0 && unicos.indexOf(par[1]) >= 0)
        unicos = unicos.filter(function (c) { return c !== par[1]; });
    });
    return {
      busca: salvo && typeof salvo.busca === "string" ? salvo.busca : "",
      filtros: unicos
    };
  }

  return {
    CATALOGO: CATALOGO,
    FILTROS: FILTROS,
    filtrar: filtrar,
    contagens: contagens,
    normalizarEstado: normalizarEstado
  };
});
