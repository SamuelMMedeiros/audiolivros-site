/* Aposentado em 01/01/2027: a web usa só a voz do navegador
   (speechSynthesis). Nenhum texto é processado aqui. */
export default async () => new Response(
  JSON.stringify({ erro: "Voz online aposentada: use a voz do navegador." }),
  { status: 410, headers: { "content-type": "application/json; charset=utf-8" } });
