// Visual identity of every system e-mail (layout "Editorial" of the admin invite, asset/email-admin-1b):
// logo + label, eyebrow, serif headline, accent rule, text, optional numbered list, dark button,
// side note, "copy the link" fallback and a footer with the reason and the legal links.
// Every text passed in is HTML already escaped by the caller.

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Inline style of bold text inside the e-mail body. */
export const B = 'style="color:#1f3344;"';
/** Bold text in the body's color. */
export const strong = (html: string) => `<strong ${B}>${html}</strong>`;
/** Highlighted word of a headline. */
export const em = (html: string) => `<em style="color:#2a7fa6;">${html}</em>`;

export type BrandEmail = {
  appUrl: string;
  /** <title> of the document */
  title: string;
  /** Hidden text shown by the inbox next to the subject */
  preheader: string;
  /** Small label at the top right (default NOTIFICAÇÃO) */
  label?: string;
  /** Small green line above the headline, in capitals */
  eyebrow: string;
  headline: string;
  paragraphs: string[];
  /** Numbered rows, e.g. "O que você pode fazer" */
  list?: { heading: string; items: string[] };
  cta?: { label: string; href: string };
  /** Text beside the green bar below the button */
  note?: string;
  /** Shows "Se o botão não funcionar…" with the button's link (default true when there is a button) */
  linkFallback?: boolean;
  /** Why the person got the e-mail (above the legal links) */
  footer: string;
};

const listRows = (items: string[]) => {
  const cell = "padding:14px 0;";
  return items
    .map((t, i, all) => {
      const border = `border-top:1px solid #e6e2d8;${i === all.length - 1 ? "border-bottom:1px solid #e6e2d8;" : ""}`;
      const n = String(i + 1).padStart(2, "0");
      return `<tr><td width="38" style="${border}${cell}font-family:Georgia,serif;font-size:15px;color:#a99bc8;">${n}</td><td style="${border}${cell}font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:21px;color:#1f3344;">${t}</td></tr>`;
    })
    .join("\n        ");
};

export function brandEmailHtml(e: BrandEmail) {
  const paragraphs = e.paragraphs
    .map((p, i) => `<p style="margin:${i === 0 ? 24 : 16}px 0 0;font-family:Helvetica,Arial,sans-serif;font-size:16px;line-height:27px;color:#4a5560;">${p}</p>`)
    .join("\n      ");

  const list = e.list
    ? `
    <tr><td class="px" style="padding:36px 48px 0;">
      <p style="margin:0 0 12px;font-family:Georgia,'Times New Roman',serif;font-size:18px;color:#1f3344;">${e.list.heading}</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        ${listRows(e.list.items)}
      </table>
    </td></tr>
`
    : "";

  const cta = e.cta
    ? `
    <tr><td class="px" style="padding:36px 48px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#1f3344" style="border-radius:6px;">
        <!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${e.cta.href}" style="height:56px;v-text-anchor:middle;width:456px;" arcsize="11%" stroke="f" fillcolor="#1f3344"><w:anchorlock/><center style="color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:bold;">${e.cta.label}</center></v:roundrect><![endif]-->
        <!--[if !mso]><!--><a href="${e.cta.href}" target="_blank" style="display:block;padding:18px 0;font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;">${e.cta.label}</a><!--<![endif]-->
      </td></tr></table>
    </td></tr>
`
    : "";

  const note = e.note
    ? `
    <tr><td class="px" style="padding:28px 48px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td width="4" style="width:4px;background:#8fa88f;border-radius:2px;font-size:0;line-height:0;">&nbsp;</td>
        <td style="padding-left:16px;font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:23px;color:#3d4752;">${e.note}</td>
      </tr></table>
    </td></tr>
`
    : "";

  const fallback =
    e.cta && e.linkFallback !== false
      ? `
    <tr><td class="px" style="padding:24px 48px 40px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:21px;color:#6b747c;">
      Se o botão não funcionar, copie e cole no navegador:<br>
      <a href="${e.cta.href}" target="_blank" style="color:#2a7fa6;word-break:break-all;">${e.cta.href}</a>
    </td></tr>
`
      : `
    <tr><td style="padding:0 0 40px;font-size:0;line-height:0;">&nbsp;</td></tr>
`;

  return `<!DOCTYPE html>
<html lang="pt-BR" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${e.title}</title>
<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->
<style>
  body{margin:0;padding:0;width:100%!important;background:#faf8f3;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
  table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
  img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic;display:block}
  a{color:#2a7fa6}
  @media only screen and (max-width:620px){
    .container{width:100%!important}
    .px{padding-left:24px!important;padding-right:24px!important}
    .h1{font-size:28px!important;line-height:34px!important}
    .outer{padding-left:12px!important;padding-right:12px!important}
  }
</style>
</head>
<body style="margin:0;padding:0;background:#faf8f3;">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#faf8f3;">${e.preheader}</div>

<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf8f3;">
<tr><td align="center" class="outer" style="padding:40px 24px 32px;">

  <table role="presentation" class="container" width="552" cellpadding="0" cellspacing="0" border="0" style="width:552px;max-width:552px;background:#ffffff;border-top:6px solid #1f3344;border-radius:4px;">

    <tr><td class="px" style="padding:32px 48px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td align="left" valign="middle"><img src="${e.appUrl}/email/consultapsi-logo.png" width="134" height="30" alt="ConsultaPsi" style="width:134px;height:30px;"></td>
        <td align="right" valign="middle" style="font-family:Helvetica,Arial,sans-serif;font-size:11px;letter-spacing:2px;font-weight:bold;color:#6b747c;">${e.label ?? "NOTIFICAÇÃO"}</td>
      </tr></table>
    </td></tr>

    <tr><td class="px" style="padding:44px 48px 0;">
      <p style="margin:0;font-family:Helvetica,Arial,sans-serif;font-size:12px;letter-spacing:2px;font-weight:bold;color:#5d7a62;">${e.eyebrow}</p>
      <h1 class="h1" style="margin:14px 0 0;font-family:Georgia,'Times New Roman',serif;font-size:36px;line-height:43px;font-weight:normal;color:#1f3344;">${e.headline}</h1>
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px;"><tr><td width="48" height="2" style="width:48px;height:2px;background:#a99bc8;font-size:0;line-height:0;">&nbsp;</td></tr></table>
      ${paragraphs}
    </td></tr>
${list}${cta}${note}${fallback}
  </table>

  <table role="presentation" class="container" width="552" cellpadding="0" cellspacing="0" border="0" style="width:552px;max-width:552px;">
    <tr><td align="center" class="px" style="padding:24px 24px 0;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:20px;color:#6b747c;">
      ${e.footer}<br>
      <a href="${e.appUrl}/privacidade" style="color:#6b747c;">Política de Privacidade</a> · <a href="${e.appUrl}/termos" style="color:#6b747c;">Termos de Uso</a>
    </td></tr>
  </table>

</td></tr>
</table>
</body>
</html>`;
}
