// The nine mails of core.identity (M4 plan \u00A75 item 4, the link mail of ADR 0026 and the address notice of ADR 0059), as templates of the registry
// `notify.template`. Each has an English and a German catalogue; the layout, the instance name, the
// logo, the contact address and the escaping come from core.notifications. A template holds no
// address or token logic: the service passes ready links, and `sensitive` marks the two that carry a
// credential, so their rendered bodies are deleted once they are sent (ADR 0019).
import { z } from '@scorpion/contracts';
import { defineTemplate } from '@scorpion/core-notifications/public';

const CATEGORY_ACCOUNT = {
  en: 'Messages about your account: welcome, approval and confirmation of your address.',
  de: 'Nachrichten zu Ihrem Konto: Willkommen, Freischaltung und Bestätigung Ihrer Adresse.',
};
const CATEGORY_ADMINISTRATION = {
  en: 'Tasks for administrators, such as registrations that wait for review.',
  de: 'Aufgaben für Administratoren, etwa Registrierungen, die auf Prüfung warten.',
};
const CATEGORY_SECURITY = {
  en: 'Security messages about your sign-in. These cannot be switched off.',
  de: 'Sicherheitsnachrichten zu Ihrer Anmeldung. Sie lassen sich nicht abschalten.',
};

const url = z.url().max(2048);
const name = z.string().min(1).max(200);

export const welcome = defineTemplate({
  key: 'identity.welcome',
  // To the person who registered: the account exists; it waits for review unless a policy activated it.
  schema: z.strictObject({ username: name, pendingReview: z.boolean(), signInUrl: url }),
  category: 'account',
  categoryDescription: CATEGORY_ACCOUNT,
  catalogue: {
    en: {
      subject: 'Welcome to {instance}',
      heading: 'Welcome, {username}',
      created: 'Your account on {instance} was created.',
      pending:
        'An administrator reviews new accounts, usually within 1 to 2 business days. We will write to you as soon as it is decided.',
      ready: 'You can sign in now.',
      action: 'Sign in',
    },
    de: {
      subject: 'Willkommen bei {instance}',
      heading: 'Willkommen, {username}',
      created: 'Ihr Konto bei {instance} wurde angelegt.',
      pending:
        'Ein Administrator prüft neue Konten, in der Regel innerhalb von 1 bis 2 Werktagen. Wir schreiben Ihnen, sobald entschieden ist.',
      ready: 'Sie können sich jetzt anmelden.',
      action: 'Anmelden',
    },
  },
  content: (data, { t, branding }) => {
    const vars = { instance: branding.instanceName, username: data.username };
    return {
      subject: t('subject', vars),
      heading: t('heading', vars),
      blocks: data.pendingReview
        ? [
            { kind: 'text', text: t('created', vars) },
            { kind: 'text', text: t('pending') },
          ]
        : [
            { kind: 'text', text: `${t('created', vars)} ${t('ready')}` },
            { kind: 'action', label: t('action'), url: data.signInUrl },
          ],
    };
  },
});

export const registrationRequest = defineTemplate({
  key: 'identity.registration-request',
  // To every administrator: somebody registered and waits for a decision.
  schema: z.strictObject({
    applicantUsername: name,
    // Absent for an account without an address (an OIDC sign-in whose provider sent none).
    applicantEmail: z.string().min(1).max(254).optional(),
    reviewUrl: url,
    // A first OIDC sign-in (ADR 0059): what the provider sent, so the approver can tell who asks.
    providerName: name.optional(),
    applicantDisplayName: z.string().min(1).max(100).optional(),
    // False when the provider did not vouch for the address.
    applicantEmailVerified: z.boolean().optional(),
    providerClaims: z
      .array(
        z.strictObject({ name: z.string().min(1).max(100), value: z.string().min(1).max(200) }),
      )
      .max(10)
      .optional(),
  }),
  category: 'administration',
  categoryDescription: CATEGORY_ADMINISTRATION,
  catalogue: {
    en: {
      subject: 'Registration request from {username}',
      heading: 'A registration waits for review',
      body: '{username} ({email}) registered on {instance} and waits for approval.',
      bodyNoEmail: '{username} registered on {instance} and waits for approval.',
      unconfirmed: '{email}, not confirmed',
      provider: 'They signed in with {provider}, which sent:',
      name: 'Name: {value}',
      claim: '{name}: {value}',
      action: 'Review registrations',
    },
    de: {
      subject: 'Registrierungsanfrage von {username}',
      heading: 'Eine Registrierung wartet auf Prüfung',
      body: '{username} ({email}) hat sich bei {instance} registriert und wartet auf Freigabe.',
      bodyNoEmail: '{username} hat sich bei {instance} registriert und wartet auf Freigabe.',
      unconfirmed: '{email}, nicht bestätigt',
      provider: 'Die Anmeldung erfolgte mit {provider}, übermittelt wurde:',
      name: 'Name: {value}',
      claim: '{name}: {value}',
      action: 'Registrierungen prüfen',
    },
  },
  content: (data, { t, branding }) => {
    const address = data.applicantEmail ?? '';
    const vars = {
      instance: branding.instanceName,
      username: data.applicantUsername,
      email: data.applicantEmailVerified === false ? t('unconfirmed', { email: address }) : address,
    };
    const sent = [
      ...(data.applicantDisplayName ? [t('name', { value: data.applicantDisplayName })] : []),
      ...(data.providerClaims ?? []).map((claim) => t('claim', claim)),
    ];
    return {
      subject: t('subject', vars),
      heading: t('heading'),
      blocks: [
        { kind: 'text', text: t(data.applicantEmail ? 'body' : 'bodyNoEmail', vars) },
        ...(data.providerName && sent.length > 0
          ? [
              { kind: 'text' as const, text: t('provider', { provider: data.providerName }) },
              { kind: 'list' as const, items: sent },
            ]
          : []),
        { kind: 'action', label: t('action'), url: data.reviewUrl },
      ],
    };
  },
});

export const approved = defineTemplate({
  key: 'identity.approved',
  schema: z.strictObject({ username: name, signInUrl: url }),
  category: 'account',
  categoryDescription: CATEGORY_ACCOUNT,
  catalogue: {
    en: {
      subject: 'Your account on {instance} was approved',
      heading: 'Your account is approved',
      body: 'Hello {username}, an administrator approved your account on {instance}. You can sign in now.',
      action: 'Sign in',
    },
    de: {
      subject: 'Ihr Konto bei {instance} wurde freigegeben',
      heading: 'Ihr Konto ist freigegeben',
      body: 'Hallo {username}, ein Administrator hat Ihr Konto bei {instance} freigegeben. Sie können sich jetzt anmelden.',
      action: 'Anmelden',
    },
  },
  content: (data, { t, branding }) => {
    const vars = { instance: branding.instanceName, username: data.username };
    return {
      subject: t('subject', vars),
      heading: t('heading'),
      blocks: [
        { kind: 'text', text: t('body', vars) },
        { kind: 'action', label: t('action'), url: data.signInUrl },
      ],
    };
  },
});

export const rejected = defineTemplate({
  key: 'identity.rejected',
  schema: z.strictObject({ username: name }),
  category: 'account',
  categoryDescription: CATEGORY_ACCOUNT,
  catalogue: {
    en: {
      subject: 'Your registration on {instance} was not approved',
      heading: 'Your registration was not approved',
      body: 'Hello {username}, an administrator did not approve your registration on {instance}.',
      contact: 'If you think this is a mistake, write to {email}.',
      contactNone: 'If you think this is a mistake, contact the administrators of {instance}.',
    },
    de: {
      subject: 'Ihre Registrierung bei {instance} wurde nicht freigegeben',
      heading: 'Ihre Registrierung wurde nicht freigegeben',
      body: 'Hallo {username}, ein Administrator hat Ihre Registrierung bei {instance} nicht freigegeben.',
      contact: 'Wenn Sie das für einen Irrtum halten, schreiben Sie an {email}.',
      contactNone:
        'Wenn Sie das für einen Irrtum halten, wenden Sie sich an die Administratoren von {instance}.',
    },
  },
  content: (data, { t, branding }) => {
    const vars = { instance: branding.instanceName, username: data.username };
    return {
      subject: t('subject', vars),
      heading: t('heading'),
      blocks: [
        { kind: 'text', text: t('body', vars) },
        {
          kind: 'text',
          text: branding.contactEmail
            ? t('contact', { email: branding.contactEmail })
            : t('contactNone', vars),
        },
      ],
    };
  },
});

export const passwordReset = defineTemplate({
  key: 'identity.password-reset',
  // Carries the link with the token: the rendered body is deleted once the mail is sent or dead.
  schema: z.strictObject({ resetUrl: url, validForMinutes: z.number().int().min(1).max(10_080) }),
  sensitive: true,
  mandatory: true,
  category: 'security',
  categoryDescription: CATEGORY_SECURITY,
  catalogue: {
    en: {
      subject: 'Reset your {instance} password',
      heading: 'Reset your password',
      body: 'Someone asked to reset the password of your account on {instance}.',
      link: 'To choose a new password, open this link within {minutes} minutes. It works once.',
      action: 'Choose a new password',
      ignore: 'If you did not ask for this, ignore this email. Your password stays as it is.',
    },
    de: {
      subject: 'Passwort für {instance} zurücksetzen',
      heading: 'Passwort zurücksetzen',
      body: 'Jemand hat darum gebeten, das Passwort Ihres Kontos bei {instance} zurückzusetzen.',
      link: 'Um ein neues Passwort zu wählen, öffnen Sie diesen Link innerhalb von {minutes} Minuten. Er funktioniert nur einmal.',
      action: 'Neues Passwort wählen',
      ignore:
        'Wenn Sie das nicht angefordert haben, ignorieren Sie diese E-Mail. Ihr Passwort bleibt unverändert.',
    },
  },
  content: (data, { t, branding }) => ({
    subject: t('subject', { instance: branding.instanceName }),
    heading: t('heading'),
    blocks: [
      { kind: 'text', text: t('body', { instance: branding.instanceName }) },
      { kind: 'text', text: t('link', { minutes: data.validForMinutes }) },
      { kind: 'action', label: t('action'), url: data.resetUrl },
      { kind: 'note', text: t('ignore') },
    ],
  }),
});

export const emailVerification = defineTemplate({
  key: 'identity.email-verification',
  schema: z.strictObject({ verifyUrl: url, validForHours: z.number().int().min(1).max(720) }),
  sensitive: true,
  mandatory: true,
  category: 'security',
  categoryDescription: CATEGORY_SECURITY,
  catalogue: {
    en: {
      subject: 'Confirm your email address for {instance}',
      heading: 'Confirm your email address',
      body: 'Please confirm that this email address belongs to your account on {instance}.',
      link: 'Open this link within {hours} hours. It works once.',
      action: 'Confirm email address',
      ignore: 'If you did not ask for this, ignore this email.',
    },
    de: {
      subject: 'E-Mail-Adresse für {instance} bestätigen',
      heading: 'E-Mail-Adresse bestätigen',
      body: 'Bitte bestätigen Sie, dass diese E-Mail-Adresse zu Ihrem Konto bei {instance} gehört.',
      link: 'Öffnen Sie diesen Link innerhalb von {hours} Stunden. Er funktioniert nur einmal.',
      action: 'E-Mail-Adresse bestätigen',
      ignore: 'Wenn Sie das nicht angefordert haben, ignorieren Sie diese E-Mail.',
    },
  },
  content: (data, { t, branding }) => ({
    subject: t('subject', { instance: branding.instanceName }),
    heading: t('heading'),
    blocks: [
      { kind: 'text', text: t('body', { instance: branding.instanceName }) },
      { kind: 'text', text: t('link', { hours: data.validForHours }) },
      { kind: 'action', label: t('action'), url: data.verifyUrl },
      { kind: 'note', text: t('ignore') },
    ],
  }),
});

export const registerAttempt = defineTemplate({
  key: 'identity.register-attempt',
  // To the owner of an address that somebody tried to register again (M4 decision 4). Holds no
  // token: the links are the sign-in page and the page where a password is asked for.
  schema: z.strictObject({ signInUrl: url, forgotPasswordUrl: url }),
  mandatory: true,
  category: 'security',
  categoryDescription: CATEGORY_SECURITY,
  catalogue: {
    en: {
      subject: 'Someone tried to register on {instance} with your address',
      heading: 'A registration used your address',
      body: 'Someone tried to register an account on {instance} with this email address. An account with this address already exists, so nothing was changed.',
      you: 'If this was you, sign in, or ask for a new password if you forgot it:',
      signIn: 'Sign in',
      forgot: 'I forgot my password',
      ignore: 'If it was not you, ignore this email. Nobody gets access to your account this way.',
    },
    de: {
      subject: 'Jemand hat versucht, sich bei {instance} mit Ihrer Adresse zu registrieren',
      heading: 'Eine Registrierung hat Ihre Adresse benutzt',
      body: 'Jemand hat versucht, bei {instance} ein Konto mit dieser E-Mail-Adresse anzulegen. Ein Konto mit dieser Adresse gibt es bereits, daher wurde nichts geändert.',
      you: 'Wenn Sie das waren, melden Sie sich an oder fordern Sie ein neues Passwort an, falls Sie es vergessen haben:',
      signIn: 'Anmelden',
      forgot: 'Passwort vergessen',
      ignore:
        'Wenn Sie das nicht waren, ignorieren Sie diese E-Mail. Niemand erhält auf diese Weise Zugang zu Ihrem Konto.',
    },
  },
  content: (data, { t, branding }) => ({
    subject: t('subject', { instance: branding.instanceName }),
    heading: t('heading'),
    blocks: [
      { kind: 'text', text: t('body', { instance: branding.instanceName }) },
      { kind: 'text', text: t('you') },
      { kind: 'action', label: t('signIn'), url: data.signInUrl },
      { kind: 'action', label: t('forgot'), url: data.forgotPasswordUrl },
      { kind: 'note', text: t('ignore') },
    ],
  }),
});

export const oidcLink = defineTemplate({
  key: 'identity.oidc-link',
  // To the address of an existing account when somebody signs in at a provider that says the address
  // is theirs (ADR 0026). Carries the link with the token, so the rendered body is deleted once the
  // mail is sent or dead. It must not read as an alarm: nothing changes until the account holder
  // confirms, signed in.
  schema: z.strictObject({
    linkUrl: url,
    providerName: name,
    validForMinutes: z.number().int().min(1).max(1440),
  }),
  sensitive: true,
  mandatory: true,
  category: 'security',
  categoryDescription: CATEGORY_SECURITY,
  catalogue: {
    en: {
      subject: 'Link {provider} to your {instance} account?',
      heading: 'Link {provider} to your account',
      body: 'Someone signed in to {instance} with {provider} using this email address. You already have an account here with this address, so nothing was linked and nobody was signed in.',
      link: 'If that was you and you want to sign in with {provider} from now on, sign in to your {instance} account, then open this link within {minutes} minutes. It works once.',
      action: 'Link {provider}',
      ignore:
        'If you did not just try to sign in with {provider}, ignore this email. Your account stays as it is.',
    },
    de: {
      subject: '{provider} mit Ihrem Konto bei {instance} verknüpfen?',
      heading: '{provider} mit Ihrem Konto verknüpfen',
      body: 'Jemand hat sich bei {instance} mit {provider} und dieser E-Mail-Adresse angemeldet. Sie haben hier bereits ein Konto mit dieser Adresse, daher wurde nichts verknüpft und niemand angemeldet.',
      link: 'Wenn Sie das waren und sich künftig mit {provider} anmelden möchten, melden Sie sich bei Ihrem Konto bei {instance} an und öffnen Sie dann diesen Link innerhalb von {minutes} Minuten. Er funktioniert nur einmal.',
      action: '{provider} verknüpfen',
      ignore:
        'Wenn Sie nicht gerade versucht haben, sich mit {provider} anzumelden, ignorieren Sie diese E-Mail. Ihr Konto bleibt unverändert.',
    },
  },
  content: (data, { t, branding }) => {
    const vars = { instance: branding.instanceName, provider: data.providerName };
    return {
      subject: t('subject', vars),
      heading: t('heading', vars),
      blocks: [
        { kind: 'text', text: t('body', vars) },
        { kind: 'text', text: t('link', { ...vars, minutes: data.validForMinutes }) },
        { kind: 'action', label: t('action', vars), url: data.linkUrl },
        { kind: 'note', text: t('ignore', vars) },
      ],
    };
  },
});

export const oidcAddressInUse = defineTemplate({
  key: 'identity.oidc-address-in-use',
  // To the holder of an address that a provider sent without vouching for it, at a first sign-in that
  // created another account (ADR 0059). Holds no token: a provider's unverified word must not bring a
  // link into anybody's mailbox. Adding the provider from the profile needs a sign-in there.
  schema: z.strictObject({ providerName: name, signInUrl: url, profileUrl: url }),
  mandatory: true,
  category: 'security',
  categoryDescription: CATEGORY_SECURITY,
  catalogue: {
    en: {
      subject: 'Someone signed in to {instance} with {provider} and your address',
      heading: 'A sign-in used your address',
      body: 'Someone signed in to {instance} with {provider}, and {provider} gave this email address. You already have an account with this address. Nothing was linked to it and nothing was changed.',
      you: 'If this was you and you want to sign in with {provider} from now on, sign in to your account and add {provider} on your profile page. The other account request is then withdrawn.',
      signIn: 'Sign in',
      profile: 'Open my profile',
      ignore: 'If it was not you, ignore this email. Nobody gets access to your account this way.',
    },
    de: {
      subject: 'Jemand hat sich bei {instance} mit {provider} und Ihrer Adresse angemeldet',
      heading: 'Eine Anmeldung hat Ihre Adresse benutzt',
      body: 'Jemand hat sich bei {instance} mit {provider} angemeldet, und {provider} hat diese E-Mail-Adresse übermittelt. Sie haben bereits ein Konto mit dieser Adresse. Es wurde nichts damit verknüpft und nichts geändert.',
      you: 'Wenn Sie das waren und sich künftig mit {provider} anmelden möchten, melden Sie sich bei Ihrem Konto an und fügen Sie {provider} auf Ihrer Profilseite hinzu. Die andere Kontoanfrage wird dann zurückgezogen.',
      signIn: 'Anmelden',
      profile: 'Mein Profil öffnen',
      ignore:
        'Wenn Sie das nicht waren, ignorieren Sie diese E-Mail. Niemand erhält auf diese Weise Zugang zu Ihrem Konto.',
    },
  },
  content: (data, { t, branding }) => {
    const vars = { instance: branding.instanceName, provider: data.providerName };
    return {
      subject: t('subject', vars),
      heading: t('heading'),
      blocks: [
        { kind: 'text', text: t('body', vars) },
        { kind: 'text', text: t('you', vars) },
        { kind: 'action', label: t('signIn'), url: data.signInUrl },
        { kind: 'action', label: t('profile'), url: data.profileUrl },
        { kind: 'note', text: t('ignore') },
      ],
    };
  },
});

export const IDENTITY_TEMPLATES = [
  welcome,
  registrationRequest,
  approved,
  rejected,
  passwordReset,
  emailVerification,
  registerAttempt,
  oidcLink,
  oidcAddressInUse,
];

/** The data each template takes, by key: what `IdentityMail.send` checks at compile time. */
export interface IdentityMailData {
  'identity.welcome': z.input<typeof welcome.schema>;
  'identity.registration-request': z.input<typeof registrationRequest.schema>;
  'identity.approved': z.input<typeof approved.schema>;
  'identity.rejected': z.input<typeof rejected.schema>;
  'identity.password-reset': z.input<typeof passwordReset.schema>;
  'identity.email-verification': z.input<typeof emailVerification.schema>;
  'identity.register-attempt': z.input<typeof registerAttempt.schema>;
  'identity.oidc-link': z.input<typeof oidcLink.schema>;
  'identity.oidc-address-in-use': z.input<typeof oidcAddressInUse.schema>;
}
