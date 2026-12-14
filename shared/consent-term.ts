// Termo de consentimento para transcrição de sessões (IA no atendimento, fase 2).
// Base: Resolução CFP nº 13/2022, art. 11 (gravação só com consentimento livre, prévio,
// informado e por escrito; menores: consentimento do responsável e anuência do paciente),
// LGPD arts. 8º, 9º, 11, I (dado de saúde: consentimento específico e destacado),
// 14 (crianças e adolescentes) e 33 (transferência internacional), Res. CFP nº 1/2009 (prontuário).
// Any change to the text needs a new version: accepted consents keep the version and hash they saw.

export const CONSENT_TERM_VERSION = "v1";

export type ConsentTermVars = {
  clinicName: string;
  psychologistName: string;
  professionalTitle: string; // "psicóloga" | "psicanalista"
  patientName: string;
  isMinor: boolean;
};

export type ConsentTermSection = { title: string; body: string };

export function consentTermSections(v: ConsentTermVars): ConsentTermSection[] {
  const who = v.isMinor ? `o(a) paciente ${v.patientName}, por quem sou responsável legal,` : "eu";
  return [
    {
      title: "O que é",
      body:
        `Com este termo, ${who} autorizo que as sessões online com ${v.psychologistName} (${v.professionalTitle}, ${v.clinicName}) ` +
        "sejam transcritas, isto é, convertidas em texto, para apoiar o registro e o acompanhamento do atendimento. " +
        "A autorização é opcional: recusar ou revogar não muda em nada o atendimento.",
    },
    {
      title: "Como funciona",
      body:
        "No início de cada sessão, a profissional confirma com você, verbalmente, se a transcrição pode ser feita naquele dia. " +
        "Durante a sessão, a tela dela mostra que a transcrição está ativa e ela pode pausar ou encerrar a qualquer momento, inclusive a seu pedido. " +
        "O áudio é usado apenas para gerar o texto e é descartado logo em seguida: nenhuma gravação de áudio ou vídeo é guardada.",
    },
    {
      title: "O que é guardado e por quanto tempo",
      body:
        "Fica guardado o texto da sessão e um resumo dele, criptografados, como parte do prontuário psicológico, pelo prazo mínimo de 5 anos " +
        "exigido pelas normas do Conselho Federal de Psicologia. A profissional pode usar esse material para escrever a evolução da sessão " +
        "e para acompanhar a sua evolução ao longo do tempo. Tudo o que for gerado é revisado por ela antes de entrar no prontuário.",
    },
    {
      title: "Quem tem acesso",
      body:
        "Somente a profissional responsável pelo seu atendimento. A recepção, a administração da clínica e a empresa que fornece o sistema " +
        "não têm acesso ao conteúdo. Todo acesso fica registrado. O sigilo profissional previsto no Código de Ética do Psicólogo vale integralmente para esse material.",
    },
    {
      title: "Uso de inteligência artificial",
      body:
        "A conversão do áudio em texto e o resumo são feitos por um serviço de inteligência artificial de terceiro, que pode processar os dados " +
        "em servidores fora do Brasil (Estados Unidos). Antes do envio, o seu nome e o seu CPF são retirados do texto. O serviço é contratado " +
        "para não usar esses dados para treinar modelos. A inteligência artificial não faz diagnóstico e não toma decisões sobre o seu tratamento: " +
        "ela apenas organiza o texto para a profissional.",
    },
    {
      title: "Seus direitos",
      body:
        "Você pode revogar esta autorização quando quiser, pelo mesmo link deste termo ou pedindo diretamente à profissional, sem custo e sem justificativa. " +
        "A revogação vale a partir dali: nenhuma nova sessão será transcrita, e você pode pedir que as transcrições já feitas sejam apagadas, " +
        "respeitado o que a lei exige guardar no prontuário. Você também pode pedir acesso, correção ou informações sobre o uso dos seus dados " +
        `(Lei Geral de Proteção de Dados, Lei nº 13.709/2018), falando com ${v.clinicName}.`,
    },
    ...(v.isMinor
      ? [
          {
            title: "Paciente menor de idade",
            body:
              "Como o(a) paciente é menor de idade, esta autorização é dada pelo responsável legal. Além dela, a profissional só fará a transcrição " +
              "se o(a) próprio(a) paciente também concordar, de forma adequada à idade dele(a), no início das sessões.",
          },
        ]
      : []),
  ];
}

export const consentDeclaration = (isMinor: boolean) =>
  isMinor
    ? "Li e entendi este termo e, como responsável legal, autorizo a transcrição das sessões online nas condições acima."
    : "Li e entendi este termo e autorizo a transcrição das minhas sessões online nas condições acima.";

/** The exact text the signer saw, used for the SHA-256 kept with the consent. */
export function consentTermText(v: ConsentTermVars) {
  const body = consentTermSections(v)
    .map((s) => `${s.title}\n${s.body}`)
    .join("\n\n");
  return `Termo de consentimento para transcrição de sessões (${CONSENT_TERM_VERSION})\n\n${body}\n\n${consentDeclaration(v.isMinor)}`;
}

export type ConsentStatus = "pending" | "accepted" | "declined" | "revoked" | "expired";
