# Brag plan — ConsultaPsi, novidades (dez/2026)

**What:** ConsultaPsi é o sistema de gestão de clínicas e consultórios de psicologia (web + app Android): agenda, salas, prontuário, financeiro.
**Focus of this video:** what changed since the October video: self-service sign-up with 7 days free, monthly plans, automatic payment via Asaas (Pix, boleto, cartão) on the Assinatura screen, automatic WhatsApp reminders, and Receita Saúde receipts.
**For whom:** psychologists who work alone and clinics with a team.
**Sets it apart:** you start alone, in a minute, with no card, and the access renews itself when the monthly fee is paid.
**Most impressive claim:** "7 dias grátis, sem cartão de crédito" + "o acesso renova sozinho".
**Visual hook:** a big "7" pops in, then "dias grátis" and "sem cartão de crédito" settle under it.
**Real UI/copy used:** pricing cards (Solo R$ 39, Intermediário R$ 99 "Para equipes", Expert R$ 149) and "Começar 7 dias grátis" from site-vendas; "Sua clínica está pronta" from signup.tsx; Assinatura section copy ("Mensalidade de … · vence em …", "Pague por Pix, boleto ou cartão. O acesso é renovado assim que o pagamento é confirmado.", "Pagar agora", "Teste grátis" → "Ativa", "Faturas"); the approved WhatsApp template text; "Recibos (Receita Saúde)" page copy. All recreated with the app's cp-* tokens and DM Sans.
**Tone:** `app-store`, with the calm "acolhimento" palette: clean feature cards, smooth slides.
**Share caption:** "Agora dá para começar sozinha: 7 dias grátis, sem cartão."

**Left out on purpose:**
- The owner panel (painel do dono). It is the platform's internal admin and shows revenue, so it doesn't belong in a public video for clinics.
- The AI assistant. It's limited by the Groq tier for now, so the video doesn't promise it.

**Privacy:** no real names. Clinic "Clínica Acolher", patients Beatriz Lima, Lucas Ferraz, Ana Martins, and the masked CPFs are fictional. Dates and amounts are illustrative UI.

## Identity
Bg #FBFAF7, ink #243647, action #287EA5, sage #8BA798/#E3EBE5, lavender #DCD8EA/#5B5486, sand #EDE3D5/#8A6A45, success #3E8E63, WhatsApp green #25D366 only on the chat header. Font DM Sans. Logo: leaf SVG from brand-logo.tsx.

## Format
Instagram Reels, 1080×1920, 30fps, H.264 + AAC. Titles at y≈290–560, product UI at y≈640–1500 (inside the Reels safe area). No URL in the video.

## Music
96 BPM (beat 0.625s), F major (Fmaj7 · Am7 · B♭maj7 · C), same family as the October video. Pad + plucked arpeggio + soft kick/rim/shaker; bell motif enters with the payment confirmation. Every click, tap and confirmation sound sits on the grid and in key.

## Storyboard (50 beats = 31.25s)
| # | Beats | Time | Scene |
|---|---|---|---|
| 1 Hook | 0–6 | 0–3.75 | "Novo no ConsultaPsi" → huge "7" pops, "dias grátis", "sem cartão de crédito" |
| 2 Planos | 6–14 | 3.75–8.75 | "Planos a partir de R$ 39 por mês." Solo / Intermediário (Para equipes) / Expert cards slide in; tap "Começar 7 dias grátis" on Intermediário (beat 12) |
| 3 Cadastro | 14–20 | 8.75–12.5 | "Sua clínica pronta em um minuto." Clinic name types, tap "Criar clínica" (16.5) → "Sua clínica está pronta" + "Teste grátis · 7 dias" |
| 4 Assinatura | 20–30 | 12.5–18.75 | "Pix, boleto ou cartão. O acesso renova sozinho." Banner "Mensalidade de R$ 99,00 · vence em 10/12" → click Pagar agora (22) → choose Pix (24) → QR → "Pagamento confirmado" (26), badge Teste grátis → Ativa, toast "Acesso renovado até 10/01/2027", Faturas row "Paga" |
| 5 WhatsApp | 30–38 | 18.75–23.75 | "Lembrete da consulta no WhatsApp, sem você digitar nada." Phone chat: the approved template message arrives (31), ticks turn blue, patient answers "Combinado, obrigada!" (35) |
| 6 Recibos | 38–44 | 23.75–27.5 | "Recibos do Receita Saúde com os dados prontos." Month's completed sessions; "Emitido" checks on beats 40, 41, 42 |
| 7 Outro | 44–50 | 27.5–31.25 | Logo, "7 dias grátis, sem cartão.", pills "A partir de R$ 39/mês" · Web · App Android |
