/*
 * Audiolivros — conta própria (criar conta, entrar, sair, recuperar
 * senha, Continuar com Google) e estatísticas registradas na conta.
 *
 * Backend: Supabase (Auth + Postgres com RLS), tabelas prefixadas
 * audiolivros_* — ver supabase/schema.sql. A chave publishable é
 * pública por design; segredo nunca entra no site.
 *
 * Sem conta ativada na configuração (js/config-conta.js), nada aqui
 * chama rede: a interface mostra o modo de teste rotulado e as
 * estatísticas continuam locais, como antes.
 *
 * Estatísticas: o aparelho é a fonte imediata (IndexedDB). Logado,
 * os dias locais sobem e os da conta descem, mesclando pelo MAIOR
 * valor de cada dia — reenviar nunca dobra nem apaga tempo ouvido.
 * Limite honesto: ouvir 30 min num aparelho e 20 min em outro no
 * mesmo dia registra 30, não 50.
 */
(function () {
  'use strict';

  var A = (window.Audiolivros = window.Audiolivros || {});
  var CFG = (window.AUDIOLIVROS_CONFIG || {}).conta || {};
  var SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.86.0/dist/umd/supabase.min.js';
  var SYNC_OWNER_KEY = 'audiolivros_stats_owner';

  var client = null;
  var clientPromise = null;
  var user = null;
  var listeners = [];
  var syncTimer = null;
  var syncing = false;
  var lastSyncAt = 0;
  var lastSyncError = '';

  function ativo() {
    return !!(CFG.ativo && CFG.supabaseUrl && CFG.supabasePublishableKey);
  }

  function emit(evento) {
    var estado = { user: user, evento: evento || '' };
    listeners.forEach(function (fn) {
      try { fn(estado); } catch (e) { /* interface não quebra a conta */ }
    });
  }

  function comTeto(promise, ms, mensagem) {
    return Promise.race([promise, new Promise(function (_, reject) {
      setTimeout(function () { reject(new Error(mensagem)); }, ms);
    })]);
  }
  function loadClient() {
    if (client) return Promise.resolve(client);
    if (clientPromise) return clientPromise;
    clientPromise = new Promise(function (resolve, reject) {
      function criar() {
        if (!window.supabase || !window.supabase.createClient) {
          reject(new Error('Não carregou o serviço de conta. Confira a conexão e tente de novo.'));
          return;
        }
        client = window.supabase.createClient(CFG.supabaseUrl, CFG.supabasePublishableKey, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            storageKey: 'audiolivros-auth-universal'
          }
        });
        client.auth.onAuthStateChange(function (evento, session) {
          var novo = session && session.user ? session.user : null;
          var mudou = (novo && novo.id) !== (user && user.id);
          user = novo;
          if (evento === 'PASSWORD_RECOVERY') emit('recuperacao');
          else if (mudou) emit(evento === 'SIGNED_OUT' ? 'saiu' : 'entrou');
          if (novo && (evento === 'SIGNED_IN' || evento === 'INITIAL_SESSION')) {
            agendarSync(800);
          }
        });
        resolve(client);
      }
      if (window.supabase && window.supabase.createClient) { criar(); return; }
      var s = document.createElement('script');
      s.src = SUPABASE_JS;
      s.async = true;
      var timerScript = setTimeout(function () {
        clientPromise = null;
        reject(new Error('O serviço de conta demorou demais. Use sem conta ou tente de novo.'));
      }, 10000);
      s.onload = function () { clearTimeout(timerScript); criar(); };
      s.onerror = function () {
        clearTimeout(timerScript);
        clientPromise = null;
        reject(new Error('Não carregou o serviço de conta. Confira a conexão e tente de novo.'));
      };
      document.head.appendChild(s);
    });
    return clientPromise;
  }

  function traduzirErro(error) {
    var msg = String((error && error.message) || error || '');
    var code = String((error && error.code) || '');
    if (/invalid login credentials/i.test(msg)) return 'E-mail ou senha incorretos.';
    if (/email not confirmed/i.test(msg)) {
      return 'Confirme seu e-mail pelo link que enviamos e depois entre.';
    }
    if (/user already registered|already been registered/i.test(msg)) {
      return 'Já existe uma conta com esse e-mail. Tente entrar.';
    }
    if (/password should be at least|weak password/i.test(msg) || code === 'weak_password') {
      return 'A senha é curta demais. Use pelo menos 8 caracteres.';
    }
    if (/rate limit|too many/i.test(msg) || code === 'over_email_send_rate_limit') {
      return 'Muitas tentativas em pouco tempo. Espere alguns minutos e tente de novo.';
    }
    if (/failed to fetch|network|503|paused|service unavailable/i.test(msg) ||
        code === '503') {
      return 'O serviço de conta está em manutenção agora. ' +
        'Use sem conta: seus livros e vozes neste aparelho continuam aqui.';
    }
    if (/invalid email/i.test(msg)) return 'Esse e-mail não parece válido.';
    return 'Não deu certo agora. Tente de novo em instantes.';
  }

  function validarEmailSenha(email, senha, exigirSenha) {
    email = String(email || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('Digite um e-mail válido.');
    }
    if (exigirSenha && String(senha || '').length < 8) {
      throw new Error('A senha precisa de pelo menos 8 caracteres.');
    }
    return email;
  }

  function textoMeta(v, max) {
    return String(v == null ? '' : v).slice(0, max);
  }
  function perfilDe(u) {
    if (!u) return null;
    var meta = u.user_metadata || {};
    return {
      userId: u.id,
      nome: textoMeta('audiolivros_nome' in meta ? meta.audiolivros_nome : (meta.full_name || meta.name || ''), 200),
      email: u.email || '',
      foto: meta.avatar_url || meta.picture || '',
      fotoGoogle: meta.picture || meta.avatar_url || '',
      bio: textoMeta(meta.audiolivros_bio || '', 300),
      cidade: textoMeta(meta.audiolivros_cidade || '', 120),
      nascimento: /^\d{4}-\d{2}-\d{2}$/.test(meta.audiolivros_nascimento || '')
        ? meta.audiolivros_nascimento : '',
      fotoOrigem: ['google', 'local', 'drive', 'nenhuma'].indexOf(meta.audiolivros_foto_origem) >= 0
        ? meta.audiolivros_foto_origem : '',
      fotoDriveId: textoMeta(meta.audiolivros_foto_drive_id || '', 200),
      fotoForma: meta.audiolivros_foto_forma === 'quadrado' ? 'quadrado' : 'circulo',
      provedor: (u.app_metadata && u.app_metadata.provider) || 'email'
    };
  }

  /* ---------------- sincronização das estatísticas ---------------- */

  function agendarSync(atraso) {
    if (!ativo() || !user) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { sincronizar(); }, atraso == null ? 60000 : atraso);
  }

  // Troca de conta no mesmo navegador: estatística local de outro
  // dono não sobe para a conta nova sem a pessoa mandar (a interface
  // pergunta). Retorna 'outro-dono' nesse caso.
  function donoLocal() {
    try { return localStorage.getItem(SYNC_OWNER_KEY) || ''; } catch (e) { return ''; }
  }
  function marcarDono(id) {
    try {
      if (id) localStorage.setItem(SYNC_OWNER_KEY, id);
      else localStorage.removeItem(SYNC_OWNER_KEY);
    } catch (e) { /* segue sem marcar */ }
  }

  function sincronizar(forcar) {
    if (!ativo() || !user || syncing || !A.DB) return Promise.resolve(false);
    var dono = donoLocal();
    if (dono && dono !== user.id && !forcar) {
      lastSyncError = 'outro-dono';
      emit('sync-outro-dono');
      return Promise.resolve(false);
    }
    syncing = true;
    return loadClient().then(function (sb) {
      // Perfil nasce no primeiro uso do Audiolivros (sem trigger
      // global no projeto compartilhado).
      var meta = user.user_metadata || {};
      return sb.from('audiolivros_profiles').upsert({
        id: user.id,
        display_name: meta.audiolivros_nome || meta.full_name || meta.name ||
          String(user.email || '').split('@')[0],
        // Foto personalizada não vira URL pública: a referência fica
        // nos metadados da conta (Drive) ou neste aparelho.
        avatar_url: (!meta.audiolivros_foto_origem ||
            meta.audiolivros_foto_origem === 'google')
          ? (meta.avatar_url || meta.picture || null) : null,
        updated_at: new Date().toISOString()
      }).then(function () { return sb; });
    }).then(function (sb) {
      return A.DB.allListeningSeconds().then(function (locais) {
        var linhas = (locais || [])
          .filter(function (r) { return r && r.dia && r.segundos > 0; })
          .map(function (r) {
            return { dia: String(r.dia).slice(0, 10), segundos: Math.round(r.segundos) };
          });
        var subir = linhas.length
          ? sb.rpc('audiolivros_mesclar_estatisticas', { linhas: linhas })
          : Promise.resolve({ error: null });
        return subir.then(function (res) {
          if (res && res.error) throw res.error;
          return sb.from('audiolivros_estatisticas_diarias')
            .select('dia, segundos')
            .eq('user_id', user.id)
            .order('dia', { ascending: true })
            .limit(4000);
        });
      }).then(function (res) {
        if (res && res.error) throw res.error;
        var remotas = (res && res.data) || [];
        return Promise.all(remotas.map(function (r) {
          return A.DB.mergeListeningSeconds(r.dia, r.segundos);
        }));
      }).then(function () {
        marcarDono(user.id);
        lastSyncAt = Date.now();
        lastSyncError = '';
        syncing = false;
        emit('sync-ok');
        return true;
      });
    }).catch(function (e) {
      // Falha de rede/serviço: local intacto, tenta no próximo gatilho.
      syncing = false;
      lastSyncError = traduzirErro(e);
      return false;
    });
  }

  /* ---------------- API pública ---------------- */

  var Conta = {
    ativo: ativo,

    get user() { return user; },
    perfil: function () { return perfilDe(user); },
    ultimoSync: function () { return lastSyncAt; },
    erroSync: function () { return lastSyncError; },

    // O projeto do serviço de conta pode estar pausado (plano
    // gratuito): sondar antes de mostrar botão que só falha.
    verificarServico: function () {
      if (!ativo()) return Promise.resolve(false);
      var ctrl = ('AbortController' in window) ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 4000) : null;
      return fetch(CFG.supabaseUrl + '/auth/v1/health', {
        headers: { apikey: CFG.supabasePublishableKey },
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (r) {
        if (timer) clearTimeout(timer);
        return !!(r && r.ok);
      }).catch(function () {
        if (timer) clearTimeout(timer);
        return false;
      });
    },

    // Google com seletor de conta de verdade: o botão personalizado
    // do GIS prendia na última conta (errada, no POCO). OAuth via
    // Supabase com prompt=select_account sempre pergunta qual conta.
    entrarGoogleOAuth: function () {
      return loadClient().then(function (sb) {
        return sb.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: window.location.origin + window.location.pathname,
            queryParams: { prompt: 'select_account' }
          }
        });
      }).then(function (res) {
        if (res && res.error) throw new Error(traduzirErro(res.error));
        return true; // navegador redireciona para o Google
      });
    },

    onChange: function (fn) {
      if (typeof fn === 'function') listeners.push(fn);
      return function () {
        listeners = listeners.filter(function (x) { return x !== fn; });
      };
    },

    // Restaura a sessão guardada (se houver) sem bloquear a abertura:
    // resolve com o perfil ou null. Sem conta ativada, nem chama rede.
    init: function () {
      if (!ativo()) return Promise.resolve(null);
      /* Sessão lenta não prende a abertura nem apaga a conta
         salva: estoura o teto, resolve null e o onAuthStateChange
         avisa depois se a sessão aparecer. */
      return comTeto(loadClient().then(function (sb) {
        return sb.auth.getSession();
      }), 6000, 'sessão demorou').then(function (res) {
        var session = res && res.data && res.data.session;
        user = session && session.user ? session.user : null;
        if (user) agendarSync(800);
        return perfilDe(user);
      }).catch(function () { return null; });
    },

    criarConta: function (nome, email, senha) {
      email = validarEmailSenha(email, senha, true);
      return loadClient().then(function (sb) {
        return sb.auth.signUp({
          email: email,
          password: senha,
          options: {
            data: { full_name: String(nome || '').trim() },
            emailRedirectTo: window.location.origin + window.location.pathname
          }
        });
      }).then(function (res) {
        if (res.error) throw new Error(traduzirErro(res.error));
        var session = res.data && res.data.session;
        user = session && session.user ? session.user : user;
        // Sem sessão = confirmação por e-mail pendente.
        return { perfil: perfilDe(user), precisaConfirmarEmail: !session };
      });
    },

    entrarEmail: function (email, senha) {
      email = validarEmailSenha(email, senha, false);
      if (!senha) throw new Error('Digite sua senha.');
      return loadClient().then(function (sb) {
        return sb.auth.signInWithPassword({ email: email, password: senha });
      }).then(function (res) {
        if (res.error) throw new Error(traduzirErro(res.error));
        user = res.data && res.data.user ? res.data.user : user;
        agendarSync(800);
        return perfilDe(user);
      });
    },

    // credential = ID token do Google Identity Services; nonce é o
    // mesmo valor passado ao initialize() do botão do Google.
    entrarGoogle: function (credential, nonce) {
      if (!credential) throw new Error('O Google não devolveu a credencial. Tente de novo.');
      return loadClient().then(function (sb) {
        return sb.auth.signInWithIdToken({
          provider: 'google',
          token: credential,
          nonce: nonce || undefined
        });
      }).then(function (res) {
        if (res.error) throw new Error(traduzirErro(res.error));
        user = res.data && res.data.user ? res.data.user : user;
        agendarSync(800);
        return perfilDe(user);
      });
    },

    recuperarSenha: function (email) {
      email = validarEmailSenha(email, '', false);
      return loadClient().then(function (sb) {
        return sb.auth.resetPasswordForEmail(email, {
          redirectTo: window.location.origin + window.location.pathname
        });
      }).then(function (res) {
        if (res.error) throw new Error(traduzirErro(res.error));
        // Resposta igual exista ou não a conta (não vaza cadastro).
        return true;
      });
    },

    definirNovaSenha: function (senha) {
      if (String(senha || '').length < 8) {
        throw new Error('A senha precisa de pelo menos 8 caracteres.');
      }
      return loadClient().then(function (sb) {
        return sb.auth.updateUser({ password: senha });
      }).then(function (res) {
        if (res.error) throw new Error(traduzirErro(res.error));
        return true;
      });
    },

    // Perfil completo: dados opcionais ficam nos metadados da
    // própria conta (só a pessoa acessa, via sessão) e nome/foto
    // pública do Google espelham na tabela com RLS. Sem SQL novo.
    salvarPerfil: function (dados) {
      dados = dados || {};
      if (!user) return Promise.reject(new Error('Entre na sua conta para salvar o perfil.'));
      var nome = textoMeta(dados.nome || '', 200).trim();
      var nascimento = String(dados.nascimento || '');
      if (nascimento && !/^\d{4}-\d{2}-\d{2}$/.test(nascimento)) {
        return Promise.reject(new Error('Data de nascimento inválida.'));
      }
      var meta = {
        audiolivros_nome: nome,
        full_name: nome,
        audiolivros_bio: textoMeta(dados.bio || '', 300).trim(),
        audiolivros_cidade: textoMeta(dados.cidade || '', 120).trim(),
        audiolivros_nascimento: nascimento,
        audiolivros_foto_origem: ['google', 'local', 'drive', 'nenhuma']
          .indexOf(dados.fotoOrigem) >= 0 ? dados.fotoOrigem : '',
        audiolivros_foto_drive_id: textoMeta(dados.fotoDriveId || '', 200),
        audiolivros_foto_forma: dados.fotoForma === 'quadrado' ? 'quadrado' : 'circulo'
      };
      return loadClient().then(function (sb) {
        return sb.auth.updateUser({ data: meta }).then(function (res) {
          if (res.error) throw new Error(traduzirErro(res.error));
          user = res.data && res.data.user ? res.data.user : user;
          return sb.from('audiolivros_profiles').upsert({
            id: user.id,
            display_name: nome || String(user.email || '').split('@')[0],
            avatar_url: meta.audiolivros_foto_origem === 'google'
              ? (perfilDe(user).fotoGoogle || null) : null,
            updated_at: new Date().toISOString()
          }).then(function (r2) {
            if (r2 && r2.error) throw new Error(traduzirErro(r2.error));
            emit('perfil');
            return perfilDe(user);
          });
        });
      });
    },

    sair: function () {
      clearTimeout(syncTimer);
      var terminar = function () {
        user = null;
        emit('saiu');
        return true;
      };
      if (!ativo() || !client) return Promise.resolve(terminar());
      // Sincroniza o que der antes de sair; rede pendurada não
      // trava a saída (teto de 4s).
      var syncComTeto = Promise.race([
        sincronizar().catch(function () {}),
        new Promise(function (resolve) { setTimeout(resolve, 4000); })
      ]);
      return syncComTeto.then(function () {
        return client.auth.signOut({ scope: 'local' }).catch(function () {});
      }).then(terminar);
    },

    sincronizar: sincronizar,
    agendarSync: agendarSync,
    donoLocal: donoLocal
  };

  // Gatilhos de sincronização: voltar para a aba e fechar/esconder.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') sincronizar();
    else agendarSync(1500);
  });

  A.Conta = Conta;
})();
