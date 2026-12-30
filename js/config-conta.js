/*
 * Audiolivros — configuração pública de conta e Drive.
 *
 * Só valores públicos por design: URL do projeto Supabase, chave
 * publishable (proteção é RLS), Client ID OAuth do Google, chave de
 * API do Picker (restrita por site/API no Google Cloud) e número do
 * projeto. Segredo (service_role, client secret) NUNCA entra aqui.
 *
 * `ativo` só vira true depois da configuração externa conferida:
 * schema.sql rodado, URLs de retorno liberadas, provedor Google com
 * o Client ID do Audiolivros autorizado (conta) e APIs Drive/Picker
 * + escopo drive.file + chave do Picker (Drive). Desligado, a
 * interface diz honestamente que ainda não foi ativado neste site —
 * nenhum botão falso.
 */
window.AUDIOLIVROS_CONFIG = {
  conta: {
    ativo: true,
    // Banco universal Supabase (projeto ativo compartilhado pelos
    // projetos do dono; Tech Smart segue isolada). Tabelas
    // prefixadas audiolivros_* com RLS dono-só — ver schema.sql.
    // Trocado em 30/12/2026: o projeto antigo (CineRadar) está
    // pausado e derrubava o login. Conta nasce nova aqui; livros,
    // vozes e progresso locais não são afetados.
    supabaseUrl: 'https://kkuvvekrkkmmidrapdsc.supabase.co',
    supabasePublishableKey: 'sb_publishable_vahbZoIFMgGFxdaX2R4kHA_ivhjIdLs'
  },
  google: {
    // Credencial Web do projeto Google Cloud "Audiolivros".
    clientId: '49500000098-rsd0deedf7sjfmts86n62ecjbhh6072p.apps.googleusercontent.com'
  },
  drive: {
    ativo: true,
    // Preencher na ativação: chave pública restrita do Picker e
    // número do projeto Google Cloud (setAppId do Picker).
    pickerApiKey: 'AIzaSyDe_ArQWGwkc5S4gfmtf24imjeJczXhKjc',
    appId: '49500000098'
  }
};
