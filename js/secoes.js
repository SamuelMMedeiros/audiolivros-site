/*
 * Audiolivros (site) — classificação de seções que não são a história
 * (créditos, sumário, dedicatória, prefácio, notas, apêndice etc.).
 *
 * Módulo PURO (sem DOM, sem rede): roda no navegador
 * (window.Audiolivros.Secoes) e no Node (module.exports) para os
 * testes unitários. Quem decide pular/ouvir é a interface/player a
 * partir daqui; este arquivo só classifica e aplica a regra.
 *
 * Conservador por desenho:
 *   - confiança >= 85  -> "sugerir-pular" (só pula na leitura
 *     recomendada ou com escolha gravada, sempre avisando);
 *   - 60–84            -> "perguntar" (a pessoa decide; lembra por livro);
 *   - < 60             -> "reproduzir" (na dúvida, ouve).
 *   - Prólogo, epílogo e capítulo numerado SEMPRE reproduzem.
 *   - Nenhum sinal sozinho chega a 85: é preciso combinar fontes
 *     (epub:type/landmarks, título, conteúdo, nome do arquivo).
 *   - Posição no livro nunca decide sozinha: só reforça (+8) ou
 *     enfraquece (-15) uma hipótese que já existe.
 * Nada aqui apaga texto: seção pulada continua navegável.
 */
(function (global) {
  'use strict';

  var CATEGORIAS = {
    creditos: 'Créditos',
    sumario: 'Sumário',
    dedicatoria: 'Dedicatória',
    prefacio: 'Prefácio',
    notas: 'Notas',
    apendice: 'Apêndice',
    agradecimentos: 'Agradecimentos',
    referencias: 'Referências',
    indice: 'Índice remissivo',
    glossario: 'Glossário',
    capa: 'Capa / folha de rosto',
    prologo: 'Prólogo',
    epilogo: 'Epílogo',
    historia: 'História',
    desconhecido: 'Não identificado'
  };

  // Onde cada seção costuma ficar: 'inicio' | 'fim' | 'pontas'.
  var POSICAO_ESPERADA = {
    creditos: 'inicio', sumario: 'inicio', dedicatoria: 'inicio',
    prefacio: 'inicio', capa: 'inicio',
    notas: 'fim', apendice: 'fim', referencias: 'fim',
    indice: 'fim', glossario: 'fim',
    agradecimentos: 'pontas'
  };

  // epub:type (EPUB 3 Structural Semantics) e roles DPUB-ARIA -> categoria.
  var TIPO_ESTRUTURA = {
    'cover': 'capa', 'titlepage': 'capa', 'halftitlepage': 'capa',
    'copyright-page': 'creditos', 'colophon': 'creditos',
    'toc': 'sumario', 'landmarks': 'sumario',
    'dedication': 'dedicatoria',
    'preface': 'prefacio', 'foreword': 'prefacio',
    'introduction': 'prefacio',
    'endnotes': 'notas', 'footnotes': 'notas', 'rearnotes': 'notas',
    'appendix': 'apendice',
    'acknowledgments': 'agradecimentos', 'acknowledgements': 'agradecimentos',
    'bibliography': 'referencias',
    'index': 'indice',
    'glossary': 'glossario',
    'prologue': 'prologo',
    'epilogue': 'epilogo',
    'chapter': 'historia', 'part': 'historia', 'volume': 'historia',
    'bodymatter': 'historia'
  };

  // Termos de título por categoria (já sem acento/minúsculas).
  var TERMOS_TITULO = {
    creditos: ['creditos', 'pagina de creditos', 'direitos autorais',
      'copyright', 'ficha catalografica', 'colofao', 'expediente',
      'dados de catalogacao', 'informacoes da edicao'],
    sumario: ['sumario', 'indice geral', 'conteudo', 'contents',
      'table of contents', 'lista de capitulos'],
    dedicatoria: ['dedicatoria', 'dedication'],
    prefacio: ['prefacio', 'preface', 'foreword', 'apresentacao',
      'introducao', 'nota do autor', 'nota da autora', 'nota do editor',
      'nota da editora', 'nota do tradutor', 'nota da tradutora',
      'carta ao leitor', 'ao leitor'],
    notas: ['notas', 'notas finais', 'notas de rodape', 'endnotes',
      'notas e referencias'],
    apendice: ['apendice', 'appendix', 'anexo', 'anexos'],
    agradecimentos: ['agradecimentos', 'acknowledgments', 'acknowledgements'],
    referencias: ['referencias', 'referencias bibliograficas', 'bibliografia',
      'bibliography', 'obras citadas', 'leituras recomendadas',
      'para saber mais'],
    indice: ['indice remissivo', 'indice alfabetico', 'index'],
    glossario: ['glossario', 'glossary'],
    capa: ['capa', 'folha de rosto', 'rosto', 'cover', 'title page'],
    prologo: ['prologo', 'prologue'],
    epilogo: ['epilogo', 'epilogue']
  };

  // Nome do arquivo dentro do EPUB (href) -> categoria (sinal fraco).
  var TERMOS_ARQUIVO = [
    [/copyright|creditos|colophon|colofao|direitos/, 'creditos'],
    [/(^|[^a-z])toc([^a-z]|$)|sumario|contents/, 'sumario'],
    [/dedicat/, 'dedicatoria'],
    [/preface|prefacio|foreword/, 'prefacio'],
    [/endnotes|footnotes|(^|[^a-z])notas([^a-z]|$)/, 'notas'],
    [/appendix|apendice|anexo/, 'apendice'],
    [/acknowledg|agradec/, 'agradecimentos'],
    [/bibliograph|referencias/, 'referencias'],
    [/glossar/, 'glossario'],
    [/titlepage|folha-de-rosto|(^|[^a-z])capa([^a-z]|$)|cover/, 'capa'],
    [/prologue|prologo/, 'prologo'],
    [/epilogue|epilogo/, 'epilogo']
  ];

  function fold(s) {
    return String(s == null ? '' : s)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, ' ');
  }

  function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

  /* Título de capítulo da história: "Capítulo 3", "Chapter IV", "Parte 2",
     número/romano sozinho. Isso protege contra pular história com
     título esquisito ("Capítulo 7 — Notas de um viajante"). */
  function tituloDeCapitulo(tituloFold) {
    if (!tituloFold) return false;
    if (/^(capitulo|chapter|parte|part|livro|book|secao|section)\s+(\d+|[ivxlcdm]+)\b/.test(tituloFold)) return true;
    if (/^\d{1,3}$/.test(tituloFold)) return true;
    if (/^[ivxlcdm]{1,7}$/.test(tituloFold)) return true;
    return false;
  }

  // "apendice a", "notas finais 2": termo + sufixo curto de numeração.
  function tituloExato(tituloFold, termo) {
    if (tituloFold === termo) return true;
    if (tituloFold.indexOf(termo + ' ') !== 0) return false;
    var resto = tituloFold.slice(termo.length + 1);
    return /^(\d+|[a-z]|[ivxlcdm]+)$/.test(resto);
  }

  function contemTermo(tituloFold, termo) {
    return (' ' + tituloFold + ' ').indexOf(' ' + termo + ' ') !== -1;
  }

  /* ---------------- sinais de conteúdo ----------------
     Amostra limitada (começo do texto) + estatísticas de linhas.
     Cada função devolve {pontos, motivo} ou null. Pontos são
     calibrados para NÃO bastarem sozinhos para pular. */
  function linhasDe(texto) {
    return String(texto || '').split(/\n+/)
      .map(function (l) { return l.trim(); }).filter(Boolean);
  }

  function sinalConteudo(categoria, texto, frases) {
    var amostra = String(texto || '').slice(0, 9000);
    var foldAmostra = fold(amostra);
    var linhas = linhasDe(amostra);
    var totalChars = String(texto || '').length;
    var primeiraLinha = linhas.length ? fold(linhas[0]) : '';
    var i, conta;

    function cabecalho(termos, pontos) {
      for (var k = 0; k < termos.length; k++) {
        if (tituloExato(primeiraLinha, termos[k])) {
          return { pontos: pontos, motivo: 'o texto começa com o título da seção' };
        }
      }
      return null;
    }

    if (categoria === 'creditos') {
      var marcadores = [
        /©|copyright/, /isbn/, /direitos reservados|todos os direitos/,
        /ficha catalografica|catalogacao na publicacao|\bcip\b/,
        /deposito legal/, /diagrama(cao|do)/, /revisao (de texto|ortografica)/,
        /traducao de|traduzido por/, /capa (de|:)/, /impresso (no|na|em)/,
        /editora\b/, /\bedicao\b/, /proibida a reproducao/
      ];
      conta = 0;
      marcadores.forEach(function (re) { if (re.test(foldAmostra) || re.test(amostra.toLowerCase())) conta++; });
      if (conta >= 4) return { pontos: 35, motivo: 'várias marcas de página de direitos (©, ISBN, edição…)' };
      if (conta >= 2) return { pontos: 26, motivo: 'marcas de página de direitos no texto' };
      if (conta === 1) return { pontos: 10, motivo: 'uma marca de página de direitos no texto' };
      return null;
    }

    if (categoria === 'sumario' || categoria === 'indice') {
      // Linhas terminando em número de página (com ou sem pontinhos).
      var comPagina = linhas.filter(function (l) {
        return /(\.{2,}|…|\s)\s*\d{1,4}\s*$/.test(l) && l.length < 110;
      }).length;
      var razao = linhas.length ? comPagina / linhas.length : 0;
      if (comPagina >= 5 && razao >= 0.4) {
        return { pontos: 35, motivo: 'lista de itens com número de página' };
      }
      if (comPagina >= 3 && razao >= 0.3) {
        return { pontos: 22, motivo: 'vários itens terminando em número de página' };
      }
      if (categoria === 'sumario') {
        var mencoes = (foldAmostra.match(/\bcapitulo\s+(\d+|[ivxlcdm]+)\b/g) || []).length;
        if (mencoes >= 4 && totalChars < 6000) {
          return { pontos: 24, motivo: 'lista curta citando vários capítulos' };
        }
      }
      return cabecalho(TERMOS_TITULO[categoria], 16);
    }

    if (categoria === 'dedicatoria') {
      if (totalChars <= 700 && /^(para|a|ao|à|aos|às|dedico|em memoria)\b/i.test(amostra.trim())) {
        return { pontos: 34, motivo: 'texto curtinho de dedicatória (“Para…”)' };
      }
      if (totalChars <= 350 && frases <= 4) {
        return { pontos: 14, motivo: 'texto muito curto, como uma dedicatória' };
      }
      return cabecalho(TERMOS_TITULO.dedicatoria, 16);
    }

    if (categoria === 'prefacio') {
      var cab = cabecalho(TERMOS_TITULO.prefacio, 18);
      var marcas = 0;
      [/neste prefacio/, /esta edicao/, /caro leitor|cara leitora/,
       /o leitor (vai|ira|encontrara)/, /escrevi este livro/,
       /ao escrever (este|o) livro/].forEach(function (re) {
        if (re.test(foldAmostra)) marcas++;
      });
      if (cab && marcas) return { pontos: 24, motivo: 'começa como prefácio e fala da edição/leitor' };
      if (cab) return cab;
      if (marcas >= 2) return { pontos: 16, motivo: 'texto falando da edição e do leitor' };
      return null;
    }

    if (categoria === 'notas') {
      var numeradas = linhas.filter(function (l) {
        return /^\[?\d{1,3}[\].)]\s+\S/.test(l);
      }).length;
      var razaoN = linhas.length ? numeradas / linhas.length : 0;
      if (numeradas >= 5 && razaoN >= 0.35) {
        return { pontos: 34, motivo: 'lista de notas numeradas' };
      }
      if (numeradas >= 3) return { pontos: 20, motivo: 'notas numeradas no texto' };
      return cabecalho(TERMOS_TITULO.notas, 16);
    }

    if (categoria === 'referencias') {
      var anos = (amostra.match(/\b(1[5-9]|20)\d{2}\b/g) || []).length;
      var editoras = (foldAmostra.match(/\beditora\b|\bed\.\b|press\b/g) || []).length;
      if (anos >= 6 && editoras >= 2) {
        return { pontos: 34, motivo: 'muitas citações com ano e editora' };
      }
      if (anos >= 4) return { pontos: 18, motivo: 'várias citações com ano' };
      return cabecalho(TERMOS_TITULO.referencias, 16);
    }

    if (categoria === 'agradecimentos') {
      var agrad = (foldAmostra.match(/\bagrade(c|ç)o\b|\bobrigad[oa]\b|\bgratidao\b/g) || []).length;
      if (agrad >= 2) return { pontos: 32, motivo: 'texto de agradecimentos' };
      if (agrad === 1) return { pontos: 14, motivo: 'menciona agradecimento' };
      return cabecalho(TERMOS_TITULO.agradecimentos, 16);
    }

    if (categoria === 'glossario') {
      var verbetes = linhas.filter(function (l) {
        return /^[^:]{2,40}:\s+\S/.test(l) && l.length < 220;
      }).length;
      if (verbetes >= 5) return { pontos: 24, motivo: 'lista de termos com definição' };
      return cabecalho(TERMOS_TITULO.glossario, 16);
    }

    if (categoria === 'apendice') {
      return cabecalho(TERMOS_TITULO.apendice, 18);
    }

    if (categoria === 'capa') {
      if (totalChars <= 300 && frases <= 5) {
        return { pontos: 18, motivo: 'quase só título/autor, como folha de rosto' };
      }
      return null;
    }

    return null;
  }

  /* Penalidade por tamanho: créditos/sumário/dedicatória gigantes
     provavelmente são história misturada (ex.: bloco de PDF sem
     sumário). Prefácio/apêndice podem ser longos de verdade. */
  function penalidadeTamanho(categoria, totalChars) {
    if (categoria === 'dedicatoria' || categoria === 'capa') {
      return totalChars > 2500 ? -25 : 0;
    }
    if (categoria === 'creditos' || categoria === 'sumario' || categoria === 'indice') {
      if (totalChars > 30000) return -25;
      if (totalChars > 12000) return -12;
      return 0;
    }
    if (totalChars > 90000) return -10;
    return 0;
  }

  function posicaoPontos(categoria, indice, total) {
    if (!total || total < 2 || indice == null) return 0;
    var esperado = POSICAO_ESPERADA[categoria];
    if (!esperado) return 0;
    var rel = indice / (total - 1);
    // Primeiros/últimos capítulos são a zona de front/back matter
    // mesmo em livro curto; o resto usa a posição relativa.
    var noInicio = indice <= 2 || rel <= 0.12;
    var noFim = indice >= total - 3 || rel >= 0.8;
    if (esperado === 'inicio') return noInicio ? 8 : (rel > 0.35 ? -15 : 0);
    if (esperado === 'fim') return noFim ? 8 : (rel < 0.55 ? -15 : 0);
    // (noInicio/noFim já cobrem as pontas; penalidade é só p/ o meio)
    return (noInicio || noFim) ? 8 : -8; // pontas
  }

  function acaoDe(confianca) {
    if (confianca >= 85) return 'sugerir-pular';
    if (confianca >= 60) return 'perguntar';
    return 'reproduzir';
  }

  function resultado(categoria, confianca, motivos, protegido) {
    confianca = clamp(Math.round(confianca || 0), 0, 98);
    return {
      categoria: categoria,
      rotulo: CATEGORIAS[categoria] || categoria,
      confianca: protegido ? 0 : confianca,
      acao: protegido ? 'reproduzir' : acaoDe(confianca),
      protegido: !!protegido,
      motivos: motivos || []
    };
  }

  /*
   * classificarCapitulo(entrada) -> {categoria, rotulo, confianca,
   *   acao, protegido, motivos[]}
   * entrada: {titulo, texto?, frases? (array ou nº), epubTipos?,
   *   landmarks?, href?, indice?, total?}
   * epubTipos/landmarks aceitam string ("toc dedication") ou array;
   * roles DPUB ("doc-toc") também são aceitos.
   */
  function classificarCapitulo(entrada) {
    entrada = entrada || {};
    var tituloFold = fold(entrada.titulo);
    var texto = entrada.texto != null ? String(entrada.texto)
      : (Array.isArray(entrada.frases) ? entrada.frases.join('\n') : '');
    var nFrases = Array.isArray(entrada.frases) ? entrada.frases.length
      : (Number(entrada.frases) || 0);
    var totalChars = texto.length;
    var indice = entrada.indice == null ? null : Number(entrada.indice);
    var total = Number(entrada.total) || 0;

    // --- estrutura: epub:type / landmarks / guide / role ---
    var tipos = [];
    [entrada.epubTipos, entrada.landmarks, entrada.roles].forEach(function (v) {
      if (!v) return;
      (Array.isArray(v) ? v : String(v).split(/[\s,]+/)).forEach(function (t) {
        t = String(t || '').toLowerCase().trim().replace(/^doc-/, '');
        if (t) tipos.push(t);
      });
    });
    var estrutura = {}; // categoria -> true
    tipos.forEach(function (t) {
      var cat = TIPO_ESTRUTURA[t];
      if (cat) estrutura[cat] = true;
    });

    // --- protegidos: prólogo/epílogo sempre reproduzem ---
    if (estrutura.prologo || tituloExato(tituloFold, 'prologo') ||
        contemTermo(tituloFold, 'prologo') && tituloFold.indexOf('prologo') === 0) {
      return resultado('prologo', 0, ['prólogo faz parte da história'], true);
    }
    if (estrutura.epilogo || tituloExato(tituloFold, 'epilogo') ||
        contemTermo(tituloFold, 'epilogo') && tituloFold.indexOf('epilogo') === 0) {
      return resultado('epilogo', 0, ['epílogo faz parte da história'], true);
    }

    var capituloNumerado = tituloDeCapitulo(tituloFold);
    var temEstruturaNaoHistoria = Object.keys(estrutura)
      .some(function (c) { return c !== 'historia'; });
    if (capituloNumerado && !temEstruturaNaoHistoria) {
      return resultado('historia', 0, ['capítulo numerado da história'], true);
    }
    if (estrutura.historia && !temEstruturaNaoHistoria && !tituloFold) {
      return resultado('historia', 0, ['marcado como corpo do livro'], true);
    }

    // --- pontua cada categoria candidata ---
    var hrefFold = fold(String(entrada.href || '').split('/').pop());
    var candidatos = [];
    Object.keys(POSICAO_ESPERADA).forEach(function (categoria) {
      var familias = {};
      var pontos = 0;
      var motivos = [];

      if (estrutura[categoria]) {
        pontos += 55; familias.estrutura = true;
        motivos.push('marcado no arquivo como ' + CATEGORIAS[categoria].toLowerCase() +
          ' (epub:type/landmarks)');
      }

      var termos = TERMOS_TITULO[categoria] || [];
      var tituloPontos = 0;
      for (var i = 0; i < termos.length; i++) {
        if (tituloExato(tituloFold, termos[i])) { tituloPontos = 45; break; }
        if (contemTermo(tituloFold, termos[i])) tituloPontos = Math.max(tituloPontos, 32);
      }
      // "introducao/apresentacao" são ambíguos (podem ser história):
      // título sozinho com esses termos vale menos.
      if (categoria === 'prefacio' && tituloPontos === 45 &&
          /^(introducao|apresentacao)$/.test(tituloFold) && !estrutura.prefacio) {
        tituloPontos = 30;
      }
      if (tituloPontos) {
        pontos += tituloPontos; familias.titulo = true;
        motivos.push('o título indica ' + CATEGORIAS[categoria].toLowerCase());
      }

      var conteudo = sinalConteudo(categoria, texto, nFrases);
      if (conteudo) {
        pontos += conteudo.pontos; familias.conteudo = true;
        motivos.push(conteudo.motivo);
      }

      for (var j = 0; j < TERMOS_ARQUIVO.length; j++) {
        if (TERMOS_ARQUIVO[j][1] === categoria && TERMOS_ARQUIVO[j][0].test(hrefFold)) {
          pontos += 15; familias.arquivo = true;
          motivos.push('o nome do arquivo interno sugere ' +
            CATEGORIAS[categoria].toLowerCase());
          break;
        }
      }

      if (!Object.keys(familias).length) return; // posição nunca sozinha
      var pos = posicaoPontos(categoria, indice, total);
      if (pos > 0) motivos.push('fica onde essa seção costuma ficar no livro');
      if (pos < 0) motivos.push('fica num lugar incomum para essa seção');
      pontos += pos;
      pontos += penalidadeTamanho(categoria, totalChars);

      // Um sinal só nunca autoriza pular sem perguntar.
      var nFamilias = Object.keys(familias).length;
      if (nFamilias < 2) pontos = Math.min(pontos, 84);
      // Capítulo numerado com marca estrutural contrária: pergunta.
      if (capituloNumerado) pontos = Math.min(pontos, 84);

      candidatos.push({ categoria: categoria, pontos: pontos, motivos: motivos });
    });

    if (!candidatos.length) {
      return resultado(tituloFold ? 'historia' : 'desconhecido', 0,
        ['sem sinais de seção fora da história'], false);
    }
    candidatos.sort(function (a, b) { return b.pontos - a.pontos; });
    var melhor = candidatos[0];
    var confianca = melhor.pontos;
    // Ambiguidade entre duas seções: pergunta em vez de sugerir.
    if (candidatos[1] && candidatos[1].pontos >= 60 &&
        melhor.pontos - candidatos[1].pontos <= 10 && confianca > 84) {
      confianca = 84;
      melhor.motivos.push('também parece ' +
        CATEGORIAS[candidatos[1].categoria].toLowerCase() + ', então confirma com você');
    }
    if (confianca < 60) {
      // Sinal fraco não vira rótulo: reproduz como história/desconhecido,
      // mas guarda a hipótese nos motivos para a interface explicar.
      return resultado(tituloFold ? 'historia' : 'desconhecido',
        Math.max(0, confianca),
        ['sinal fraco de ' + CATEGORIAS[melhor.categoria].toLowerCase() +
          ' — na dúvida, reproduz'], false);
    }
    return resultado(melhor.categoria, confianca, melhor.motivos, false);
  }

  /* Classifica a lista inteira (posição entra com índice/total) e
     devolve cópias com .secao anexada. Não muta os capítulos. */
  function classificarLivro(capitulos) {
    var lista = capitulos || [];
    return lista.map(function (ch, i) {
      var copia = Object.assign({}, ch);
      copia.secao = classificarCapitulo({
        titulo: ch.titulo,
        texto: ch.texto,
        frases: ch.frases,
        epubTipos: ch.epubTipos,
        landmarks: ch.landmarks,
        roles: ch.roles,
        href: ch.href,
        indice: i,
        total: lista.length
      });
      return copia;
    });
  }

  /*
   * decidir(classificacao, opcoes) -> 'ouvir' | 'pular' | 'perguntar'
   * opcoes: {escolha: 'pular'|'ouvir'|null (gravada neste livro),
   *          modo: 'recomendada'|'tudo'|null (null = livro antigo,
   *                 sem revisão de importação),
   *          explicito: bool (a pessoa tocou nesta seção),
   *          retomandoMeio: bool (já estava ouvindo dentro dela)}
   * 'pular' aqui NUNCA é silêncio: quem chama avisa e oferece
   * "ouvir mesmo assim".
   */
  function decidir(classificacao, opcoes) {
    opcoes = opcoes || {};
    if (!classificacao || classificacao.protegido) return 'ouvir';
    if (opcoes.explicito || opcoes.retomandoMeio) return 'ouvir';
    if (opcoes.escolha === 'ouvir') return 'ouvir';
    if (opcoes.escolha === 'pular') return 'pular';
    if (opcoes.modo === 'tudo') return 'ouvir';
    if (classificacao.acao === 'sugerir-pular') {
      // Sem revisão (livro antigo): sugere perguntando na 1ª vez.
      return opcoes.modo === 'recomendada' ? 'pular' : 'perguntar';
    }
    if (classificacao.acao === 'perguntar') return 'perguntar';
    return 'ouvir';
  }

  /* Escolha padrão da revisão de importação no modo recomendado:
     >=85 pula, 60–84 ouve (a pessoa pode trocar antes de salvar). */
  function escolhaPadraoRecomendada(classificacao) {
    if (!classificacao || classificacao.protegido) return 'ouvir';
    return classificacao.acao === 'sugerir-pular' ? 'pular' : 'ouvir';
  }

  /* Valida uma classificação vinda de backup/IndexedDB antigo.
     Devolve objeto limpo ou null (aí quem chama reclassifica). */
  function sanitizarSecao(bruta) {
    if (!bruta || typeof bruta !== 'object') return null;
    var categoria = String(bruta.categoria || '');
    if (!CATEGORIAS[categoria]) return null;
    var confianca = clamp(Math.round(Number(bruta.confianca) || 0), 0, 98);
    var protegido = !!bruta.protegido ||
      categoria === 'prologo' || categoria === 'epilogo';
    return {
      categoria: categoria,
      rotulo: CATEGORIAS[categoria],
      confianca: protegido ? 0 : confianca,
      acao: protegido ? 'reproduzir' : acaoDe(confianca),
      protegido: protegido,
      motivos: (Array.isArray(bruta.motivos) ? bruta.motivos : [])
        .slice(0, 6).map(function (m) { return String(m).slice(0, 200); })
    };
  }

  function sanitizarEscolhas(brutas) {
    var out = {};
    if (!brutas || typeof brutas !== 'object') return out;
    Object.keys(brutas).slice(0, 5000).forEach(function (k) {
      var indice = Number(k);
      if (!isFinite(indice) || indice < 0 || indice > 20000) return;
      if (brutas[k] === 'pular' || brutas[k] === 'ouvir') {
        out[String(Math.round(indice))] = brutas[k];
      }
    });
    return out;
  }

  var Secoes = {
    CATEGORIAS: CATEGORIAS,
    classificarCapitulo: classificarCapitulo,
    classificarLivro: classificarLivro,
    decidir: decidir,
    escolhaPadraoRecomendada: escolhaPadraoRecomendada,
    sanitizarSecao: sanitizarSecao,
    sanitizarEscolhas: sanitizarEscolhas,
    fold: fold
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Secoes;
  }
  if (global) {
    var A = (global.Audiolivros = global.Audiolivros || {});
    A.Secoes = Secoes;
  }
})(typeof window !== 'undefined' ? window : null);
