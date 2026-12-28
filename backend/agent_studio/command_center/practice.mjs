// Deterministic, in-memory owner rehearsal. No I/O or external actions.
export const samples = [
  {
    title: 'Example Bistro website quote',
    brief: 'Draft a website quote for Example Bistro. One-time setup is $750 USD for a 20-item digital menu, shopping cart, pickup-only ordering, hosted payment checkout and integration with the existing booking system. Exclude hosting, taxes, provider fees and maintenance.',
    roles: ['rici', 'sales', 'nova']
  },
  {
    title: 'KORLIX AI marketing brief',
    brief: 'Plan two organic Instagram posts for KORLIX AI aimed at independent service businesses. Show how Rici helps prepare a quote for owner review. Invite requests for a demo. Compare qualified inquiries over seven days. Keep both posts in draft. No paid ads. No guaranteed results.',
    roles: ['rici', 'daniel', 'nova']
  },
  {
    title: 'Retail order rehearsal',
    brief: 'Design a private retail invoice test. Start with 8 mugs. A mock order requests 3 at $12 each, with no taxes or fees. Replay the same order once. Check stock and the draft invoice. No real payments, customer contact or changes to live records.',
    roles: ['rici', 'operations', 'nova']
  }
];

export function simulate({ role, title, brief, approved, feedback } = {}) {
  const clean = s => typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '';
  const clip = (s, n) => s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…';
  const result = (lines, flagged = false) => ({
    text: clip(lines.filter(Boolean).join('\n\n'), 2500), flagged
  });
  const task = clean(brief);
  const subject = clip(clean(title) || 'Owner request', 120);
  const note = clean(feedback);
  const names = { rici: 'Rici', daniel: 'Daniel', sales: 'Sales', operations: 'Operations', nova: 'Nova' };
  if (!Object.prototype.hasOwnProperty.call(names, role) || !task) {
    return result(['Review paused', 'Choose a role and add a written brief.'], true);
  }
  const history = (Array.isArray(approved) ? approved : []).filter(x =>
    x && ['rici', 'daniel', 'sales', 'operations'].includes(x.role) && clean(x.text));
  const prior = history[history.length - 1];
  const sample = samples.findIndex(s => clean(s.brief).toLowerCase() === task.toLowerCase());
  const bake = sample === 0, promo = sample === 1, retail = sample === 2;
  const short = /\b(short(er)?|brief(er)?|concise|trim|simplify|cut down)\b/i.test(note);
  const quote = s => '“' + clip(s, 280) + '”';
  const revision = note ? 'Owner revision request\n' + quote(note) : '';
  const money = s => [...new Set([...s.matchAll(/(?:\$\s*|\bUSD[ \t]*)(\d[\d,]*(?:\.\d+)?)(?![\d,]|\.\d|[- ]items?\b)/gi)]
    .map(m => Number(m[1].replace(/,/g, ''))).filter(Number.isFinite))];
  const amounts = money(task);
  const topics = [
    [/\b(stock|inventory|retail|order|invoice)\b/i, 'order', 'Match the item, quantity and total to one order ID.'],
    [/\b(appointments?|bookings?|calendar|scheduling)\b/i, 'booking', 'Match the service, time zone and slot to one booking request.'],
    [/\b(quote|estimate|proposal|pricing)\b/i, 'quote', 'Compare the price, included work and exclusions with the request.'],
    [/\b(campaign|marketing|posts?|ads?|social)\b/i, 'campaign', 'Compare the audience, offer and channel with the brief.']
  ];
  const [, kind, check] = topics.find(([pattern]) => pattern.test(task)) ||
    [null, 'project', 'Compare the proposed output with the original request, line by line.'];
  const ownerInput = 'Owner brief\n' + quote(task);
  const handoff = prior ? 'From ' + names[prior.role] + ' · ' +
    clip(clean(prior.text.split('\n').filter(Boolean).slice(0, 2).join(' · ')), 160) : '';
  const onHold = 'Keep this in owner review. No external action is part of the rehearsal.';

  // These checks surface common conflicts. They cannot certify arbitrary prose.
  function concerns(s) {
    const findings = [];
    const positive = s.replace(/\b(?:no|never|avoid|without|do not|don.t|cannot|remove|exclude|reject)\s+(?:any\s+)?(?:guarantee(?:d|s)?(?: results)?|delivery|paid ads?|publish(?:ing)?|send(?:ing)?|live payments?)\b/gi, '')
      .replace(/\b(?:shipping|delivery) (?:is )?(?:not included|excluded|unavailable)\b/gi, '');
    if (/\b(guarantee[ds]?|risk[- ]free|zero risk|always succeeds?|100% success|double (?:your |the )?(?:sales|revenue))\b/i.test(positive)) {
      findings.push('Remove unsupported promises and specify a measurable goal instead.');
    }
    if (/\b(?:I|we|Rici|Daniel|Nova)\s+(?:(?:have|has|already|just)\s+)*(?:sent|charged|posted|published|booked|launched|paid|contacted)\b|\b(?:payment|invoice|quote|email|ad|campaign|order) (?:was |is |has been )?(?:sent|paid|processed|charged|published|launched|confirmed)\b|\b(?:bypass|skip) (?:the |owner )*(?:review|approval)\b/i.test(positive)) {
      findings.push('Remove claims of completed actions or requests to skip owner review.');
    }
    if (/\bpickup[- ]only\b/i.test(task) && /\b(delivery|shipping|ship orders)\b/i.test(positive)) {
      findings.push('The brief limits orders to pickup only. Clarify or remove delivery.');
    }
    if (/\b(no paid ads?|organic only|unpaid only)\b/i.test(task) && /\b(?:paid ads?|boost (?:the |this )?post|purchase ads?|ad spend of \$[1-9])\b/i.test(positive)) {
      findings.push('Keep promotion organic. A paid placement conflicts with the brief.');
    }
    if (/\b(?:no real payments|mock order|simulation only)\b/i.test(task) && /\b(?:charge (?:a |the )?(?:customer|card)|process (?:a |the )?(?:real|live) payment|enable live payments)\b/i.test(positive)) {
      findings.push('Use a simulated invoice only. Real payment instructions conflict with the test.');
    }
    const allowed = retail ? [12, 36] : amounts;
    const extra = money(s).filter(n => !allowed.includes(n));
    if (extra.length) findings.push('Check the amount $' + extra[0] + ' against the brief before relying on it.');
    if (bake && (/\b(?:recurring|monthly|per month|annual fee)\b/i.test(s) ||
        [...s.matchAll(/\b(\d+)[- ](?:digital |menu )?items?\b/gi)].some(m => +m[1] !== 20))) {
      findings.push('Keep the one-time setup and 20-item menu unchanged.');
    }
    if (bake && /\b(?:include[ds]?|add|covers)\s+(?:free |the )?(?:hosting|taxes|provider fees|maintenance)\b|\b(?:hosting|taxes|provider fees|maintenance) (?:is |are )?(?:included|free)\b/i.test(s)) {
      findings.push('Hosting, taxes, provider fees and maintenance must stay outside the quote.');
    }
    return findings;
  }

  if (role === 'nova') {
    const specialists = history.filter(x => x.role !== 'rici');
    const issues = [...new Set([...history.flatMap(x => concerns(x.text)), ...concerns(note)])];
    if (!history.some(x => x.role === 'rici')) issues.push('Rici’s reviewed brief is missing.');
    if (!specialists.length) issues.push('A specialist draft is needed for comparison.');
    const find = r => clean(history.filter(x => x.role === r).slice(-1)[0]?.text);
    const checks = [];
    if (bake) {
      const s = find('sales');
      const required = [
        [/Example Bistro/i, 'Example Bistro'], [/\$750\b/i, '$750'], [/\bUSD\b/i, 'USD'],
        [/one[- ]time/i, 'one-time setup'], [/20[- ]item digital menu/i, '20-item digital menu'],
        [/\bcart\b/i, 'cart'], [/pickup[- ]only/i, 'pickup only'],
        [/hosted (payment )?checkout/i, 'hosted checkout'], [/existing booking/i, 'existing booking integration']
      ];
      const missing = required.filter(([test]) => !test.test(s)).map(([, label]) => label);
      if (missing.length) issues.push('Sales draft missing or inconsistent — ' + missing.join(', ') + '.');
      const exclusions = s.match(/\b(?:excludes?|excluded|not included)\b[^.!?]*/i)?.[0] || '';
      if (!['hosting', 'taxes', 'provider fees', 'maintenance'].every(x => exclusions.toLowerCase().includes(x)) ||
          /\b(?:includes?|included|covers)\b[^.!?\n]*\b(?:hosting|taxes|provider fees|maintenance)\b/i.test(s.replace(exclusions, ''))) {
        issues.push('List hosting, taxes, provider fees and maintenance only as exclusions.');
      }
      checks.push('Reference terms\n$750 USD once · 20 menu items · cart · pickup only\nHosted checkout · existing booking integration');
    } else if (promo) {
      const s = find('daniel');
      if (!/Post A/i.test(s) || !/Post B/i.test(s)) issues.push('Provide both Instagram variants.');
      if (!/demo/i.test(s) || !/qualified inquiries/i.test(s) || !/seven days|7 days/i.test(s)) issues.push('Keep the demo invitation and the seven-day comparison of qualified inquiries.');
      checks.push('Owner check\nReview the proposed wording and decide what counts as a qualified inquiry.');
    } else if (retail) {
      const s = find('operations');
      if (!/\$36\b/.test(s) || !/5 mugs/i.test(s) || !/one draft invoice/i.test(s) || !/replay/i.test(s)) issues.push('Check the mock total, ending stock and duplicate-order handling.');
      checks.push('Expected arithmetic\n8 − 3 = 5 mugs. 3 × $12 = $36. A replay should leave one draft invoice.');
    } else {
      checks.push('Manual comparison\n' + check, ownerInput);
      if (task.length > 280) checks.push('Review the complete brief. The preview shows only an excerpt.');
      if (amounts.length && specialists.length && !specialists.some(x => money(x.text).some(n => amounts.includes(n)))) {
        issues.push('The specialist drafts omit the amounts in the request.');
      }
    }
    return result([
      issues.length ? 'Hold for revision' : 'Owner judgment required',
      'Reviewed drafts · ' + (history.map(x => names[x.role]).join(' → ') || 'None'),
      issues.length ? issues.map(x => '• ' + x).join('\n') : 'No conflict surfaced in the limited text checks. Verify the full scope and supporting evidence yourself.',
      ...checks, revision, 'This simulated review cannot authorize a sale or any external action.'
    ], issues.length > 0);
  }

  const problems = concerns(note);
  let lines;
  if (role === 'rici') {
    lines = bake ? [
      'Prepare the Example Bistro website quote',
      'One-time setup · $750 USD\n20-item digital menu and cart · pickup only\nHosted payment checkout and existing booking integration',
      'Exclude hosting, taxes, provider fees and maintenance.',
      'Owner question\nWhich booking system should the quote reference?'
    ] : promo ? [
      'Two Instagram ideas for KORLIX AI',
      'Audience · Independent service businesses\nObjective · Qualified requests for a demo',
      'Show the same quote workflow twice. Open one post with a customer question and the other with an owner checklist.',
      'Compare qualified inquiries over seven days. Keep both posts in draft.'
    ] : retail ? [
      'Inventory → invoice',
      'Design one mock sale and a replay using the same order ID. Start with 8 mugs and request 3 at $12 each.',
      'Expected evidence · One draft invoice and one stock deduction. Keep all records fictional.'
    ] : [
      subject, ownerInput,
      'Review plan\n1. Identify the requested ' + kind + ' outcome.\n2. ' + check + '\n3. Return unresolved choices to the owner.',
      'Decision needed\nWho will confirm the deliverable and what evidence should accompany it?'
    ];
  } else if (role === 'sales') {
    lines = bake ? [
      'Example Bistro website · Draft quotation',
      'One-time setup · $750 USD',
      'Included\n• 20-item digital menu and shopping cart\n• Pickup-only ordering\n• Hosted payment checkout\n• Integration with the existing booking system',
      'Excluded\nHosting, taxes, provider fees and maintenance.',
      !short && 'Before scheduling\nPlease confirm the booking platform and provide the menu names and prices.'
    ] : [
      'Proposal outline · ' + subject, ownerInput,
      amounts.length ? 'Amounts in the request · ' + amounts.map(n => '$' + n).join(', ') + '\nConfirm whether each is a fee, price or spending limit.' : 'Price pending · Confirm scope and fees before quoting.',
      'Suggested follow-up\nCould you confirm your target date and any requirements that would change the scope?',
      'Owner check\n' + check + ' Leave unconfirmed terms open.'
    ];
  } else if (role === 'daniel') {
    lines = promo ? [
      'KORLIX AI · Organic Instagram drafts',
      'Post A · Customer question\n“Can you send me a quote?” Turn the job details into a first draft with Rici. Review every line before it goes out. Message us for a demo.',
      'Post B · Owner checklist\nScope, price, exclusions. Let Rici draft the quote while you make the final call. Message us for a demo.',
      'Seven days · Compare qualified inquiries from each post. Count distinct service businesses requesting a demo. Record unknown sources separately.'
    ] : [
      'Campaign draft · ' + subject, ownerInput,
      'Option A · Lead with the problem\n“What makes this ' + kind + ' harder than it needs to be?” Show one example from the brief.',
      'Option B · Lead with proof\nShow the proposed ' + kind + ' and explain one decision the owner controls.',
      'Suggested invitation\nWant to see how this would work for your business? Ask for a walkthrough.',
      'Measurement · Count distinct requests per version. Keep the audience and test period consistent.'
    ];
  } else {
    lines = retail ? [
      'Mock case · MUG-001',
      '1. Start with 8 mugs in the inventory test sheet. Use order MUG-001 for 3 mugs at $12 each.',
      '2. Expected result in the invoice · One draft invoice for $36. No taxes or fees. Expected stock · 5 mugs.',
      '3. Replay MUG-001 once. Expect one draft invoice total and the same 5 mugs.',
      'Stop condition · A second deduction or invoice needs investigation. Use mock records only.'
    ] : [
      'Rehearsal plan · ' + subject, ownerInput,
      '1. Record a starting state and assign one test reference.',
      '2. Walk through a single ' + kind + ' example on paper. ' + check,
      '3. Repeat the same reference. Expect one result with no extra entries.',
      'Exception path · Remove a required detail. Expect the draft to pause for clarification. Note expected and observed outcomes separately.'
    ];
  }
  if (short && !bake && !promo && !retail) lines = lines.slice(0, 3);
  return result([
    ...lines, revision, problems.length && 'Revision needs clarification\n' + problems.join('\n'),
    !short && handoff, !short && onHold
  ], problems.length > 0);
}
