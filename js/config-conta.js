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
    // Projeto Supabase reaproveitado (plano gratuito: 2 projetos
    // ativos, já usados). Tabelas prefixadas audiolivros_*.
    supabaseUrl: 'https://qylarruacgxljiwbdoxo.supabase.co',
    supabasePublishableKey: 'sb_publishable_1lPlv2K0qBL2ryhGq9my9g__B26xTSi'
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
