// System default texts of the document templates. A clinic that never edited a template uses these;
// the admin can replace them with the clinic's own text, and each professional can keep her own
// version (document_templates). They are trusted constants: the editor turns this HTML into its JSON
// on the browser. <span data-field="…"></span> is an automatic field (shared/document-content.ts).
// The signature (name, title, CRP and line) is added by the print layout, not by the text.

export type SystemTemplate = {
  key: string;
  title: string;
  description: string;
  /** Highlighted only for minors or patients with a guardian. */
  forGuardians?: boolean;
  html: string;
};

const f = (key: string) => `<span data-field="${key}"></span>`;

export const SESSION_FIELDS = ["sessao.data", "sessao.horario"];

export const SYSTEM_TEMPLATES: SystemTemplate[] = [
  {
    key: "declaracao_comparecimento",
    title: "Declaração de comparecimento",
    description: "Para escola, trabalho ou plano. Escolha a sessão e sai com data e horário.",
    html: `
<h2 style="text-align: center">DECLARAÇÃO DE COMPARECIMENTO</h2>
<p></p>
<p style="text-align: justify">Declaro, para os devidos fins, que ${f("paciente.nome")}, CPF ${f("paciente.cpf")}, compareceu a atendimento psicológico no dia ${f("sessao.data")}, no horário de ${f("sessao.horario")}.</p>
<p style="text-align: justify">Por ser expressão da verdade, firmo a presente declaração.</p>
<p></p>
<p style="text-align: right">${f("clinica.nome")}, ${f("hoje")}.</p>`,
  },
  {
    key: "contrato_atendimento",
    title: "Contrato de atendimento",
    description: "Combinados do atendimento: sessões, valores, faltas, sigilo e dados.",
    html: `
<h2 style="text-align: center">CONTRATO DE PRESTAÇÃO DE SERVIÇOS PSICOLÓGICOS</h2>
<p style="text-align: justify"><strong>Contratante:</strong> ${f("paciente.nome")}, CPF ${f("paciente.cpf")}, residente em ${f("paciente.endereco")}.</p>
<p style="text-align: justify"><strong>Contratada:</strong> ${f("psicologa.nome")}, ${f("psicologa.titulo")}, CRP ${f("psicologa.crp")}, atendendo em ${f("clinica.nome")}.</p>
<h3>1. Objeto</h3>
<p style="text-align: justify">Prestação de serviços de atendimento psicológico, com sessões de cerca de 50 minutos, na frequência combinada entre as partes, presencialmente ou on-line.</p>
<h3>2. Valores e pagamento</h3>
<p style="text-align: justify">O valor de cada sessão é de R$ __________, pago __________ (por sessão ou ao final de cada mês), por Pix, transferência ou outro meio combinado. O valor pode ser reajustado uma vez por ano, com aviso prévio de 30 dias.</p>
<h3>3. Faltas e remarcações</h3>
<p style="text-align: justify">A sessão pode ser desmarcada ou remarcada, sem custo, com aviso de pelo menos 24 horas. A falta sem aviso prévio será cobrada normalmente. A sessão cancelada pela profissional não é cobrada e será reposta em horário combinado.</p>
<h3>4. Sigilo</h3>
<p style="text-align: justify">Tudo o que for tratado nas sessões é protegido pelo sigilo profissional, nos termos do Código de Ética Profissional do Psicólogo. O sigilo só pode ser quebrado nas situações previstas no próprio Código, buscando sempre o menor prejuízo ao paciente.</p>
<h3>5. Prontuário e dados pessoais</h3>
<p style="text-align: justify">A profissional mantém o registro documental dos atendimentos (prontuário), guardado de forma segura pelo prazo mínimo de 5 anos, conforme as normas do Conselho Federal de Psicologia. Os dados pessoais e de saúde são tratados apenas para a prestação do serviço e o cumprimento dessas obrigações, conforme a Lei Geral de Proteção de Dados (Lei nº 13.709/2018).</p>
<h3>6. Encerramento</h3>
<p style="text-align: justify">Qualquer das partes pode encerrar o atendimento a qualquer momento, preferencialmente em uma sessão de encerramento. Ficam devidas apenas as sessões já realizadas e as faltas sem aviso.</p>
<p></p>
<p style="text-align: right">${f("clinica.nome")}, ${f("hoje")}.</p>
<p></p>
<p>______________________________________________</p>
<p>${f("paciente.nome")} (ou responsável legal)</p>`,
  },
  {
    key: "autorizacao_responsaveis",
    title: "Autorização dos responsáveis",
    description: "Para crianças e adolescentes: o responsável autoriza o atendimento.",
    forGuardians: true,
    html: `
<h2 style="text-align: center">AUTORIZAÇÃO PARA ATENDIMENTO PSICOLÓGICO</h2>
<p></p>
<p style="text-align: justify">Eu, ${f("responsavel.nome")}, CPF ${f("responsavel.cpf")}, responsável legal por ${f("paciente.nome")}, nascido(a) em ${f("paciente.nascimento")}, autorizo a realização de atendimento psicológico com ${f("psicologa.nome")}, ${f("psicologa.titulo")}, CRP ${f("psicologa.crp")}, em ${f("clinica.nome")}.</p>
<p style="text-align: justify">Declaro estar ciente de que:</p>
<ul>
<li><p style="text-align: justify">o conteúdo das sessões é protegido pelo sigilo profissional; serão compartilhadas comigo apenas as informações necessárias para promover medidas em benefício do(a) paciente, conforme o Código de Ética Profissional do Psicólogo;</p></li>
<li><p style="text-align: justify">posso pedir esclarecimentos sobre o andamento do atendimento e revogar esta autorização a qualquer momento;</p></li>
<li><p style="text-align: justify">os dados pessoais e de saúde do(a) paciente são tratados conforme a Lei Geral de Proteção de Dados, com o cuidado previsto para dados de crianças e adolescentes.</p></li>
</ul>
<p></p>
<p style="text-align: right">${f("clinica.nome")}, ${f("hoje")}.</p>
<p></p>
<p>______________________________________________</p>
<p>${f("responsavel.nome")}, responsável legal</p>`,
  },
  {
    key: "consentimento_ia",
    title: "Consentimento para uso de IA",
    description: "Versão em papel do consentimento para apoio de inteligência artificial no registro.",
    html: `
<h2 style="text-align: center">TERMO DE CONSENTIMENTO PARA USO DE INTELIGÊNCIA ARTIFICIAL</h2>
<p></p>
<p style="text-align: justify">Eu, ${f("paciente.nome")}, CPF ${f("paciente.cpf")}, autorizo que ${f("psicologa.nome")}, ${f("psicologa.titulo")}, CRP ${f("psicologa.crp")}, utilize ferramentas de inteligência artificial para apoiar o registro do meu atendimento, como a transcrição de sessões on-line e a preparação de rascunhos da evolução.</p>
<p style="text-align: justify">Estou ciente de que:</p>
<ul>
<li><p style="text-align: justify">a autorização é opcional, e recusar ou revogar não muda em nada o atendimento;</p></li>
<li><p style="text-align: justify">todo texto gerado é revisado pela profissional antes de entrar no prontuário;</p></li>
<li><p style="text-align: justify">nenhuma gravação de áudio ou vídeo é guardada; o texto é armazenado de forma criptografada e só a profissional responsável tem acesso a ele;</p></li>
<li><p style="text-align: justify">o tratamento desses dados de saúde segue a Lei Geral de Proteção de Dados (art. 11, I) e o sigilo previsto no Código de Ética Profissional do Psicólogo;</p></li>
<li><p style="text-align: justify">posso revogar esta autorização a qualquer momento, por escrito ou diretamente com a profissional.</p></li>
</ul>
<p></p>
<p style="text-align: right">${f("clinica.nome")}, ${f("hoje")}.</p>
<p></p>
<p>______________________________________________</p>
<p>${f("paciente.nome")} (ou responsável legal)</p>`,
  },
];

export const systemTemplate = (key: string) => SYSTEM_TEMPLATES.find((t) => t.key === key);
