// Messages for new controls also serve as fallbacks for other locales.
export const bosFallbackMessages = {
  error: {
    title: 'Sign-in error',
    tryAgainMessage: 'Something went wrong. Please try again.',
  },
  bosAuth: {
    showPassword: 'Show password',
    hidePassword: 'Hide password',
    // B2
    copy: 'Copy setup key',
    copied: 'Copied',
  },
  otp: {
    submitsWhenComplete: 'Submits automatically when all six digits are entered.',
    verified: 'Verified',
    set: {
      setupKeyLabel: "Can't scan? Enter this setup key",
      openInApp: 'Open in authenticator app',
      alreadySetUp: 'Your authenticator is already set up.',
    },
  },
  verify: {
    errors: {
      inviteGone:
        'This invitation was cancelled or has expired. Ask your admin to invite you again.',
    },
  },
  loginname: {
    placeholders: { loginname: 'you@company.com' },
    noAccount: "Don't have an account?",
  },
  register: {
    placeholders: {
      firstname: 'Enter your first name',
      lastname: 'Enter your last name',
      email: 'you@company.com',
    },
    haveAccount: 'Already have an account?',
    signIn: 'Sign in',
  },
  password: {
    set: {
      resetRequested: 'Check your email',
      resetTitle: 'Set a new password',
      emailInstructions:
        'If the account can be reset, you’ll receive an email with a link to choose a new password.',
      descriptionCode: 'Choose and confirm your new password.',
    },
  },
  pending: {
    title: 'Account pending verification',
    chip: 'Pending verification',
    heading: 'Your account is awaiting verification',
    lead: "Once an admin verifies your account, we'll notify you by email.",
    submitted: 'Your sign-up request has been submitted.',
    watchMail: 'Keep an eye on your work email. No further action is needed right now.',
    back: 'Back to sign in',
    caption: 'You can sign in once your account is verified.',
  },
};

// The provider returns its own default catalog as custom messages, even on a
// fresh instance. Apply only Business OS copy overrides after that catalog.
export const bosEnglishMessages = {
  loginname: {
    title: 'Welcome to Business OS',
    description: 'Create your Northstar workspace and make work feel a little more human.',
    // Shown as the link in "Don't have an account? Sign up".
    register: 'Sign up',
    // e2e selects this field by its "Email or username" label, so Figma's "Work email" is not used.
    labels: { loginname: 'Email or username', usernameOrEmail: 'Email or username' },
  },
  password: {
    verify: {
      title: 'Welcome to Business OS',
      resetPassword: 'Forgot password?',
    },
    set: {
      title: 'Create New Password',
      submit: 'Verify and Continue',
    },
  },
  register: {
    title: 'Sign Up to Business OS',
    description: 'Create your Business OS account and make work feel a little more human.',
    labels: { email: 'Work email' },
    password: { labels: { password: 'Create a password' } },
  },
  otp: {
    verify: {
      // B2: Figma "Two-Step Verification" wording. The page knows the login name only, never the delivery
      // address, so the email and SMS leads do not name it.
      title: 'Two-Step Verification',
      submit: 'Verify and Continue',
      totpDescription: 'Enter the six-digit code from your authenticator app.',
      emailDescription:
        'We sent a verification code to your email address. Enter the code below to confirm your identity.',
      smsDescription:
        'We sent a verification code by text message. Enter the code below to confirm your identity.',
      labels: { code: 'Verification code' },
    },
    set: {
      labels: { code: 'Verification code' },
      totpRegisterDescription:
        'Scan the QR code with your authenticator app, then enter the six-digit code it shows.',
    },
  },
};

type TotpSetupMessages = {
  bosAuth: { copy: string; copied: string };
  otp: {
    submitsWhenComplete: string;
    set: {
      totpRegisterDescription: string;
      setupKeyLabel: string;
      openInApp: string;
      alreadySetUp: string;
    };
  };
};

// TOTP setup page texts per language. Applied after ZITADEL's catalog, which still carries the old
// "scan the QR code or open the URL manually" lead for every language and would win over locales/*.json.
export const bosTotpSetupMessages: Record<string, TotpSetupMessages> = {
  de: {
    bosAuth: { copy: 'Einrichtungsschlüssel kopieren', copied: 'Kopiert' },
    otp: {
      submitsWhenComplete: 'Wird automatisch gesendet, sobald alle sechs Ziffern eingegeben sind.',
      set: {
        totpRegisterDescription:
          'Scannen Sie den QR-Code mit Ihrer Authentifizierungs-App und geben Sie dann den sechsstelligen Code ein, den sie anzeigt.',
        setupKeyLabel: 'Scannen nicht möglich? Geben Sie diesen Einrichtungsschlüssel ein',
        openInApp: 'In Authentifizierungs-App öffnen',
        alreadySetUp: 'Ihre Authentifizierungs-App ist bereits eingerichtet.',
      },
    },
  },
  es: {
    bosAuth: { copy: 'Copiar clave de configuración', copied: 'Copiado' },
    otp: {
      submitsWhenComplete: 'Se envía automáticamente al introducir los seis dígitos.',
      set: {
        totpRegisterDescription:
          'Escanea el código QR con tu app de autenticación y luego introduce el código de seis dígitos que muestra.',
        setupKeyLabel: '¿No puedes escanearlo? Introduce esta clave de configuración',
        openInApp: 'Abrir en la app de autenticación',
        alreadySetUp: 'Tu app de autenticación ya está configurada.',
      },
    },
  },
  fr: {
    bosAuth: { copy: 'Copier la clé de configuration', copied: 'Copié' },
    otp: {
      submitsWhenComplete: 'Envoi automatique dès que les six chiffres sont saisis.',
      set: {
        totpRegisterDescription:
          "Scannez le QR code avec votre application d'authentification, puis saisissez le code à six chiffres qu'elle affiche.",
        setupKeyLabel: 'Impossible de scanner ? Saisissez cette clé de configuration',
        openInApp: "Ouvrir dans l'application d'authentification",
        alreadySetUp: "Votre application d'authentification est déjà configurée.",
      },
    },
  },
  it: {
    bosAuth: { copy: 'Copia chiave di configurazione', copied: 'Copiato' },
    otp: {
      submitsWhenComplete:
        'Viene inviato automaticamente quando hai inserito tutte e sei le cifre.',
      set: {
        totpRegisterDescription:
          'Scansiona il codice QR con la tua app di autenticazione, poi inserisci il codice a sei cifre che mostra.',
        setupKeyLabel: 'Non riesci a scansionarlo? Inserisci questa chiave di configurazione',
        openInApp: "Apri nell'app di autenticazione",
        alreadySetUp: 'La tua app di autenticazione è già configurata.',
      },
    },
  },
  nl: {
    bosAuth: { copy: 'Configuratiesleutel kopiëren', copied: 'Gekopieerd' },
    otp: {
      submitsWhenComplete: 'Wordt automatisch verzonden zodra alle zes cijfers zijn ingevoerd.',
      set: {
        totpRegisterDescription:
          'Scan de QR-code met jouw authenticator-app en voer daarna de zescijferige code in die de app toont.',
        setupKeyLabel: 'Lukt scannen niet? Voer deze configuratiesleutel in',
        openInApp: 'Openen in authenticator-app',
        alreadySetUp: 'Jouw authenticator-app is al ingesteld.',
      },
    },
  },
  pl: {
    bosAuth: { copy: 'Kopiuj klucz konfiguracji', copied: 'Skopiowano' },
    otp: {
      submitsWhenComplete:
        'Kod zostanie wysłany automatycznie po wpisaniu wszystkich sześciu cyfr.',
      set: {
        totpRegisterDescription:
          'Zeskanuj kod QR w aplikacji uwierzytelniającej, a następnie wpisz wyświetlony sześciocyfrowy kod.',
        setupKeyLabel: 'Nie możesz zeskanować? Wpisz ten klucz konfiguracji',
        openInApp: 'Otwórz w aplikacji uwierzytelniającej',
        alreadySetUp: 'Twoja aplikacja uwierzytelniająca jest już skonfigurowana.',
      },
    },
  },
  pt: {
    bosAuth: { copy: 'Copiar chave de configuração', copied: 'Copiado' },
    otp: {
      submitsWhenComplete: 'Enviado automaticamente quando os seis dígitos forem digitados.',
      set: {
        totpRegisterDescription:
          'Escaneie o QR Code com seu app autenticador e depois digite o código de seis dígitos exibido.',
        setupKeyLabel: 'Não consegue escanear? Digite esta chave de configuração',
        openInApp: 'Abrir no app autenticador',
        alreadySetUp: 'Seu app autenticador já está configurado.',
      },
    },
  },
  ru: {
    bosAuth: { copy: 'Копировать ключ настройки', copied: 'Скопировано' },
    otp: {
      submitsWhenComplete: 'Отправляется автоматически после ввода всех шести цифр.',
      set: {
        totpRegisterDescription:
          'Отсканируйте QR-код в приложении-аутентификаторе, затем введите шестизначный код, который оно покажет.',
        setupKeyLabel: 'Не удаётся отсканировать? Введите этот ключ настройки',
        openInApp: 'Открыть в приложении-аутентификаторе',
        alreadySetUp: 'Приложение-аутентификатор уже настроено.',
      },
    },
  },
  uk: {
    bosAuth: { copy: 'Копіювати ключ налаштування', copied: 'Скопійовано' },
    otp: {
      submitsWhenComplete: 'Надсилається автоматично після введення всіх шести цифр.',
      set: {
        totpRegisterDescription:
          'Відскануйте QR-код у застосунку автентифікації, потім введіть шестизначний код, який він покаже.',
        setupKeyLabel: 'Не вдається відсканувати? Введіть цей ключ налаштування',
        openInApp: 'Відкрити в застосунку автентифікації',
        alreadySetUp: 'Застосунок автентифікації вже налаштовано.',
      },
    },
  },
  zh: {
    bosAuth: { copy: '复制设置密钥', copied: '已复制' },
    otp: {
      submitsWhenComplete: '输入全部六位数字后将自动提交。',
      set: {
        totpRegisterDescription: '使用认证应用程序扫描二维码，然后输入它显示的六位数验证码。',
        setupKeyLabel: '无法扫描？请输入此设置密钥',
        openInApp: '在认证应用程序中打开',
        alreadySetUp: '你的认证应用程序已设置完成。',
      },
    },
  },
  ja: {
    bosAuth: { copy: 'セットアップキーをコピー', copied: 'コピーしました' },
    otp: {
      submitsWhenComplete: '6桁すべてを入力すると自動的に送信されます。',
      set: {
        totpRegisterDescription:
          '認証アプリでQRコードをスキャンし、表示された6桁のコードを入力してください。',
        setupKeyLabel: 'スキャンできない場合は、このセットアップキーを入力してください',
        openInApp: '認証アプリで開く',
        alreadySetUp: '認証アプリはすでに設定されています。',
      },
    },
  },
  tr: {
    bosAuth: { copy: 'Kurulum anahtarını kopyala', copied: 'Kopyalandı' },
    otp: {
      submitsWhenComplete: 'Altı hanenin tamamı girildiğinde otomatik olarak gönderilir.',
      set: {
        totpRegisterDescription:
          'QR kodunu kimlik doğrulama uygulamanızla tarayın, ardından uygulamanın gösterdiği altı haneli kodu girin.',
        setupKeyLabel: 'Tarayamıyor musunuz? Bu kurulum anahtarını girin',
        openInApp: 'Kimlik doğrulama uygulamasında aç',
        alreadySetUp: 'Kimlik doğrulama uygulamanız zaten kurulu.',
      },
    },
  },
  ar: {
    bosAuth: { copy: 'نسخ مفتاح الإعداد', copied: 'تم النسخ' },
    otp: {
      submitsWhenComplete: 'يُرسَل تلقائياً عند إدخال الأرقام الستة كلها.',
      set: {
        totpRegisterDescription:
          'امسح رمز الاستجابة السريعة باستخدام تطبيق المصادقة، ثم أدخل الرمز المكوّن من ستة أرقام الذي يعرضه.',
        setupKeyLabel: 'لا يمكنك المسح؟ أدخل مفتاح الإعداد هذا',
        openInApp: 'فتح في تطبيق المصادقة',
        alreadySetUp: 'تطبيق المصادقة لديك مُعدّ بالفعل.',
      },
    },
  },
  hu: {
    bosAuth: { copy: 'Beállítási kulcs másolása', copied: 'Másolva' },
    otp: {
      submitsWhenComplete: 'Automatikusan elküldjük, amint mind a hat számjegyet beírtad.',
      set: {
        totpRegisterDescription:
          'Olvasd be a QR-kódot a hitelesítő alkalmazásoddal, majd írd be a megjelenő hatjegyű kódot.',
        setupKeyLabel: 'Nem sikerül beolvasni? Írd be ezt a beállítási kulcsot',
        openInApp: 'Megnyitás a hitelesítő alkalmazásban',
        alreadySetUp: 'A hitelesítő alkalmazásod már be van állítva.',
      },
    },
  },
};
