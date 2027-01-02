// Which controls of a page may be tried while it is imported (plan-import-clicks). Only what changes the page itself is
// wanted; anything that could send, buy, sign in or out, delete or leave is never touched, and neither is a control that
// does not tell what it does. Pure: the facts are read elsewhere (`find.ts`), so every rule can be tested without a page.

import type { ClickReason } from '@lakar/codegen/capture';

export type ControlFacts = {
  tag: string;
  role?: string | undefined;
  /** `type` of a button, when it is written down. */
  type?: string | undefined;
  /** What a person reads: label, text, title, alternative text. */
  name: string;
  /** Everything else someone can read or hear on it. */
  also?: readonly string[] | undefined;
  /** It says more than is looked at here. */
  long?: boolean | undefined;
  /** Names made by developers: class, id, `data-*`, icon names. */
  hints?: string | undefined;
  /** Belongs to a form, or is a form field. */
  inForm?: boolean | undefined;
  /** Can be typed into. */
  editable?: boolean | undefined;
  /** Absolute link target, or as written when it is not an address. */
  href?: string | undefined;
  download?: boolean | undefined;
  /** Part of a cookie or privacy notice. */
  consent?: boolean | undefined;
  /** The page says it shows and hides something: `aria-expanded`, `aria-controls`, `aria-haspopup`, a tab, `<summary>`. */
  declares?: boolean | undefined;
  /** Small things without a picture that are built the same and stand together: the dots of a carousel. */
  dots?: boolean | undefined;
  /** One of exactly two icon buttons built the same: previous and next. */
  pair?: boolean | undefined;
};

/** `link`: no control, but a link that can be kept as one. */
export type Verdict = { ok: true } | { ok: false; reason?: ClickReason; link?: true };

/** Form fields and everything that stands in for one. */
const FIELD_TAGS = /^(input|select|textarea|option|label|output|meter|progress|video|audio|iframe|object|embed)$/;
const FIELD_ROLES = /^(textbox|searchbox|combobox|listbox|option|checkbox|radio|switch|slider|spinbutton|menuitemcheckbox|menuitemradio)$/;

/** Words of languages that separate them with spaces; whole words, in any inflection that is listed. */
const ACTS = [
  // English
  'yes', 'ok', 'okay', 'continue', 'proceed', 'add', 'activate', 'approve', 'invite', 'resend', 'cancel subscription', 'cancel membership', 'close account', 'close my account', 'close your account', 'notify me', 'opt out', 'opt-out',
  'buy', 'pay', 'purchase', 'order', 'preorder', 'pre-order', 'checkout', 'check out', 'cart', 'basket', 'bag', 'donate', 'bid', 'rent', 'book', 'reserve', 'sign in', 'sign-in', 'signin', 'sign up', 'sign-up', 'signup', 'sign out', 'sign-out', 'signout', 'log in', 'log-in', 'login', 'log out', 'log-out', 'logout', 'register', 'join', 'enroll', 'apply', 'delete', 'remove', 'erase', 'clear', 'discard', 'deactivate', 'unsubscribe', 'subscribe', 'send', 'submit', 'post', 'publish', 'comment', 'reply', 'download', 'upload', 'install', 'import', 'export', 'share', 'follow', 'unfollow', 'like', 'dislike', 'vote', 'upvote', 'downvote', 'report', 'block', 'favorite', 'favourite', 'bookmark', 'wishlist', 'save', 'copy', 'print', 'call', 'chat', 'contact us', 'email', 'e-mail', 'message', 'confirm', 'agree', 'accept', 'reject', 'decline', 'deny', 'allow', 'get started', 'start free', 'free trial', 'try free', 'try it free', 'try for free', 'upgrade', 'connect', 'continue with', 'search', 'refund', 'redeem', 'claim', 'withdraw', 'transfer', 'deposit',
  // Indonesian, Malay
  'beli', 'bayar', 'pesan', 'keranjang', 'masuk', 'keluar', 'daftar', 'gabung', 'hapus', 'berlangganan', 'langganan', 'kirim', 'unduh', 'unggah', 'bagikan', 'ikuti', 'suka', 'setuju', 'terima', 'tolak', 'simpan', 'salin', 'cetak', 'cari', 'hubungi', 'padam', 'muat turun', 'kongsi', 'hantar', 'troli',
  // Spanish
  'comprar', 'compra', 'pagar', 'pedir', 'pedido', 'carrito', 'cesta', 'iniciar sesión', 'iniciar sesion', 'cerrar sesión', 'cerrar sesion', 'entrar', 'acceder', 'salir', 'registrarse', 'regístrate', 'registrate', 'registro', 'eliminar', 'borrar', 'quitar', 'suscribirse', 'suscríbete', 'suscribete', 'enviar', 'publicar', 'descargar', 'subir', 'compartir', 'seguir', 'me gusta', 'aceptar', 'rechazar', 'guardar', 'copiar', 'imprimir', 'buscar', 'reservar', 'donar',
  // Portuguese
  'encomendar', 'carrinho', 'sair', 'cadastrar', 'cadastre-se', 'inscrever', 'inscreva-se', 'excluir', 'apagar', 'remover', 'assinar', 'baixar', 'transferir', 'compartilhar', 'partilhar', 'curtir', 'gosto', 'aceitar', 'rejeitar', 'recusar', 'salvar', 'pesquisar', 'doar',
  // French
  'acheter', 'payer', 'commander', 'panier', 'se connecter', 'connexion', 'déconnexion', 'deconnexion', 'se déconnecter', "s'inscrire", 's’inscrire', 'inscription', 'supprimer', 'effacer', 'retirer', "s'abonner", 's’abonner', 'envoyer', 'publier', 'télécharger', 'telecharger', 'partager', 'suivre', "j'aime", 'j’aime', 'accepter', 'refuser', 'enregistrer', 'copier', 'imprimer', 'rechercher', 'réserver', 'reserver', 'valider', 'faire un don',
  // German
  'kaufen', 'jetzt kaufen', 'bezahlen', 'zahlen', 'bestellen', 'warenkorb', 'einkaufswagen', 'zur kasse', 'kasse', 'anmelden', 'einloggen', 'abmelden', 'ausloggen', 'registrieren', 'löschen', 'loeschen', 'entfernen', 'abonnieren', 'abbestellen', 'senden', 'absenden', 'abschicken', 'veröffentlichen', 'herunterladen', 'hochladen', 'teilen', 'folgen', 'gefällt mir', 'akzeptieren', 'zustimmen', 'ablehnen', 'speichern', 'kopieren', 'drucken', 'suchen', 'buchen', 'reservieren', 'spenden',
  // Italian
  'acquista', 'acquistare', 'compra ora', 'paga', 'pagare', 'ordina', 'ordinare', 'carrello', 'accedi', 'esci', 'registrati', 'iscriviti', 'elimina', 'rimuovi', 'cancella', 'abbonati', 'invia', 'pubblica', 'scarica', 'carica', 'condividi', 'segui', 'mi piace', 'accetta', 'accetto', 'rifiuta', 'salva', 'copia', 'stampa', 'cerca', 'prenota', 'dona',
  // Dutch
  'kopen', 'koop', 'betalen', 'bestel', 'winkelwagen', 'winkelmandje', 'inloggen', 'uitloggen', 'registreren', 'aanmelden', 'afmelden', 'verwijderen', 'verwijder', 'abonneren', 'verzenden', 'versturen', 'plaatsen', 'downloaden', 'delen', 'volgen', 'vind ik leuk', 'accepteren', 'weigeren', 'opslaan', 'kopiëren', 'afdrukken', 'zoeken', 'boeken', 'reserveren', 'doneren',
  // Polish, Turkish, Vietnamese
  'kup', 'zapłać', 'zamów', 'koszyk', 'zaloguj', 'wyloguj', 'zarejestruj', 'usuń', 'subskrybuj', 'wyślij', 'pobierz', 'udostępnij', 'obserwuj', 'akceptuję', 'odrzuć', 'zapisz', 'szukaj', 'satın al', 'öde', 'sipariş', 'sepet', 'sepete ekle', 'giriş', 'giriş yap', 'çıkış', 'kayıt ol', 'sil', 'kaldır', 'abone ol', 'gönder', 'indir', 'paylaş', 'takip et', 'beğen', 'kabul et', 'reddet', 'kaydet', 'ara', 'mua', 'thanh toán', 'đặt hàng', 'giỏ hàng', 'đăng nhập', 'đăng xuất', 'đăng ký', 'xóa', 'gửi', 'tải xuống', 'chia sẻ', 'theo dõi',
  // Swedish
  'köp', 'köpa', 'betala', 'beställ', 'beställa', 'kundvagn', 'varukorg', 'kassan', 'till kassan', 'logga in', 'logga ut', 'registrera', 'registrera dig', 'skapa konto', 'ta bort', 'radera', 'prenumerera', 'avsluta prenumeration', 'avprenumerera', 'skicka', 'publicera', 'ladda ner', 'ladda upp', 'dela', 'följ', 'gilla', 'godkänn', 'acceptera', 'avvisa', 'neka', 'spara', 'kopiera', 'skriv ut', 'sök', 'boka', 'lägg till', 'fortsätt', 'bekräfta', 'ja', 'avsluta konto',
  // Czech
  'koupit', 'kup', 'zaplatit', 'objednat', 'košík', 'do košíku', 'přidat do košíku', 'pokladna', 'přihlásit', 'přihlásit se', 'odhlásit', 'odhlásit se', 'registrovat', 'zaregistrovat se', 'registrace', 'smazat', 'odstranit', 'odebírat', 'odhlásit odběr', 'zrušit předplatné', 'zrušit účet', 'odeslat', 'poslat', 'zveřejnit', 'stáhnout', 'nahrát', 'sdílet', 'sledovat', 'líbí se mi', 'přijmout', 'souhlasím', 'odmítnout', 'uložit', 'kopírovat', 'vytisknout', 'hledat', 'rezervovat', 'přidat', 'pokračovat', 'potvrdit', 'ano',
  // Greek
  'αγορά', 'αγοράστε', 'πληρωμή', 'πληρώστε', 'παραγγελία', 'παραγγείλετε', 'καλάθι', 'στο καλάθι', 'προσθήκη στο καλάθι', 'ταμείο', 'σύνδεση', 'είσοδος', 'αποσύνδεση', 'έξοδος', 'εγγραφή', 'διαγραφή', 'κατάργηση', 'αφαίρεση', 'κατάργηση εγγραφής', 'απεγγραφή', 'ακύρωση συνδρομής', 'αποστολή', 'δημοσίευση', 'λήψη', 'μεταφόρτωση', 'κοινοποίηση', 'κοινή χρήση', 'ακολουθήστε', 'μου αρέσει', 'αποδοχή', 'αποδέχομαι', 'συμφωνώ', 'απόρριψη', 'αποθήκευση', 'αντιγραφή', 'εκτύπωση', 'αναζήτηση', 'κράτηση', 'προσθήκη', 'συνέχεια', 'επιβεβαίωση', 'ναι',
  // Hungarian
  'vásárlás', 'megveszem', 'megvásárlás', 'fizetés', 'megrendelés', 'megrendelem', 'rendelés', 'kosár', 'kosárba', 'pénztár', 'bejelentkezés', 'belépés', 'kijelentkezés', 'kilépés', 'regisztráció', 'regisztrálok', 'törlés', 'eltávolítás', 'feliratkozás', 'feliratkozom', 'leiratkozás', 'előfizetés', 'előfizetés lemondása', 'fiók törlése', 'küldés', 'elküldés', 'közzététel', 'letöltés', 'feltöltés', 'megosztás', 'követés', 'tetszik', 'elfogadom', 'elfogadás', 'elutasítás', 'elutasítom', 'mentés', 'másolás', 'nyomtatás', 'keresés', 'foglalás', 'hozzáadás', 'folytatás', 'tovább a fizetéshez', 'megerősítés', 'igen',
  // Romanian
  'cumpără', 'cumpara', 'plătește', 'plateste', 'plată', 'comandă', 'comanda', 'coș', 'coșul', 'adaugă în coș', 'adauga in cos', 'finalizează comanda', 'autentificare', 'conectare', 'intră în cont', 'deconectare', 'ieșire', 'înregistrare', 'înregistrează-te', 'creează cont', 'șterge', 'sterge', 'elimină', 'abonează-te', 'aboneaza-te', 'dezabonare', 'dezabonează-te', 'anulează abonamentul', 'închide contul', 'trimite', 'publică', 'descarcă', 'descarca', 'încarcă', 'distribuie', 'urmărește', 'îmi place', 'acceptă', 'accept', 'refuză', 'respinge', 'salvează', 'salveaza', 'copiază', 'tipărește', 'caută', 'rezervă', 'adaugă', 'adauga', 'continuă', 'continua', 'confirmă', 'da',
  // Russian, Ukrainian
  'купить', 'оплатить', 'заказать', 'корзина', 'в корзину', 'войти', 'вход', 'выйти', 'регистрация', 'зарегистрироваться', 'удалить', 'подписаться', 'отписаться', 'отправить', 'опубликовать', 'скачать', 'поделиться', 'нравится', 'принять', 'отклонить', 'сохранить', 'копировать', 'печать', 'найти', 'поиск', 'купити', 'замовити', 'кошик', 'увійти', 'вийти', 'видалити', 'підписатися', 'надіслати', 'завантажити', 'прийняти',
  // Arabic, Hebrew, Hindi
  'شراء', 'اشتر', 'ادفع', 'الدفع', 'طلب', 'السلة', 'تسجيل الدخول', 'تسجيل الخروج', 'دخول', 'خروج', 'تسجيل', 'حذف', 'اشترك', 'إرسال', 'تحميل', 'تنزيل', 'مشاركة', 'متابعة', 'إعجاب', 'قبول', 'رفض', 'حفظ', 'بحث', 'קנה', 'לתשלום', 'התחבר', 'התנתק', 'הרשמה', 'מחק', 'שלח', 'הורד', 'שתף', 'खरीदें', 'भुगतान', 'लॉग इन', 'लॉग आउट', 'साइन अप', 'हटाएं', 'भेजें', 'डाउनलोड', 'साझा करें', 'सदस्यता',
];
/** Languages without spaces between words: found anywhere in the name. */
const ACTS_INSIDE = [
  '購入', '买', '買', '支払', '支付', '付款', '注文', '订购', '訂購', '下单', '下單', 'カート', '购物车', '購物車', 'ログイン', 'ログアウト', 'サインイン', 'サインアップ', '登录', '登入', '登錄', '登出', '退出', '登録', '注册', '註冊', '削除', '删除', '刪除', '購読', '订阅', '訂閱', '送信', '发送', '發送', '提交', '投稿', '发布', '發佈', 'ダウンロード', '下载', '下載', 'アップロード', '上传', '上傳', '共有', 'シェア', '分享', 'フォロー', '关注', '關注', 'いいね', '点赞', '同意', '承諾', '拒否', '接受', '拒绝', '拒絕', '保存', '检索', '検索', '搜索', '搜尋', '予約', '预订', '預訂', '申し込', '問い合わせ',
  '구매', '결제', '주문', '장바구니', '로그인', '로그아웃', '회원가입', '가입', '삭제', '구독', '보내기', '전송', '제출', '게시', '다운로드', '업로드', '공유', '팔로우', '좋아요', '동의', '수락', '거부', '저장', '검색', '예약',
  'ซื้อ', 'ชำระเงิน', 'สั่งซื้อ', 'ตะกร้า', 'เข้าสู่ระบบ', 'ออกจากระบบ', 'สมัคร', 'ลบ', 'ส่ง', 'ดาวน์โหลด', 'แชร์', 'ติดตาม', 'ยอมรับ', 'ปฏิเสธ',
];
/** In class names and ids only what cannot mean anything else: `order-2` and `share-grid` are layout. */
const ACTS_HINT = /(?:^|[^a-z])(?:add-?to-?(?:cart|bag|basket)|cart-?(?:add|btn|button|toggle|icon)|buy-?(?:now|btn|button)|check-?out|purchase|payment-?(?:btn|button)|log-?(?:in|out|off)|sign-?(?:in|up|out)|register|delete|remove|trash(?:-?2)?|subscribe|unsubscribe|submit|download|upload|paper-?plane|send|share-?(?:btn|button|icon|2)|like-?(?:btn|button)|follow-?(?:btn|button)|heart|bookmark|logout|donate|print|clipboard|copy-?(?:btn|button|link|code))(?![a-z])/;
const CONSENT = /(?:^|[^\p{L}])(?:accept|reject|decline|allow|deny|agree|consent|got it|akzeptieren|ablehnen|zustimmen|accepter|refuser|aceptar|rechazar|aceitar|rejeitar|accetta|rifiuta|accepteren|weigeren|setuju|terima|tolak|godkänn|acceptera|avvisa|neka|přijmout|souhlasím|odmítnout|αποδοχή|αποδέχομαι|συμφωνώ|απόρριψη|elfogadom|elfogadás|elutasítás|elutasítom|acceptă|refuză|respinge)(?:[^\p{L}]|$)/iu;
/** Developer names that tell what an icon button without a label does. */
const KNOWN_HINT = /(?:^|[^a-z])(?:next|prev|previous|forward|backward|arrow|chevron|caret|slide[rs]?|carousel|swiper|slick|splide|embla|glide|flickity|dots?|bullets?|pagination|pager|indicator|tabs?|accordion|collapse|collapsible|expand(?:er)?|toggle[rs]?|dropdown|menu|burger|hamburger|nav-?toggle|navbar-?toggler|close|dismiss|disclosure|faq|plus|minus|x)(?![a-z])/;

/** Letters as they are read: no look-alike forms, no soft hyphens or other characters nobody sees, lower case. */
export const readAs = (s: string): string => s.normalize('NFKC').replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const words = (list: readonly string[]) => new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}])(?:${list.map((w) => readAs(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{M}\\p{N}])`, 'iu');
const ACTS_WORD = words(ACTS);
const INSIDE = new RegExp(ACTS_INSIDE.map(readAs).join('|'), 'u');
/** A price by itself is a button to buy. */
const MONEY = '(?:[$€£¥₹₩₽₺₴฿₫]|(?:us|ca|au|nz|hk|s)\\$|r\\$|rp|rm|kr|zł|kč|ft|lei|chf|usd|eur|gbp|jpy|idr|sek|nok|dkk|pln|czk|huf|ron|inr|brl)';
const PRICE = new RegExp(`^(?:from |only |just |ab |ab nur )?(?:${MONEY}\\.?\\s?\\d[\\d.,' ]*|\\d[\\d.,' ]*\\s?${MONEY}\\.?)(?:\\s?(?:/|per|a|pro|par)\\s?\\p{L}{1,8})?$`, 'u');

/** camelCase and snake_case → words with dashes, lower case. */
export const hintWords = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/_/g, '-').toLowerCase();

/** Whether the names developers gave a control say so. */
export const hintsAct = (hints: string): boolean => ACTS_HINT.test(hintWords(hints));

/** Whether the name of a control says that it does more than change what the page shows. */
export const namesAction = (name: string): boolean => {
  const read = readAs(name);
  return ACTS_WORD.test(read) || INSIDE.test(read) || PRICE.test(read);
};

/** Words of links that sign out, delete or end something: following them on a board would do just that. */
const ENDS = [
  'sign out', 'sign-out', 'signout', 'log out', 'log-out', 'logout', 'log off', 'sign off', 'unsubscribe', 'opt out', 'opt-out', 'delete', 'remove', 'erase', 'deactivate', 'revoke', 'cancel subscription', 'cancel membership', 'cancel order', 'close account', 'close my account', 'close your account',
  'keluar', 'hapus', 'berhenti berlangganan', 'cerrar sesión', 'cerrar sesion', 'eliminar', 'borrar', 'darse de baja', 'cancelar suscripción', 'terminar sessão', 'encerrar sessão', 'sair', 'excluir', 'apagar', 'cancelar inscrição', 'déconnexion', 'deconnexion', 'se déconnecter', 'supprimer', 'se désabonner', 'désinscription', 'abmelden', 'ausloggen', 'löschen', 'loeschen', 'abbestellen', 'kündigen', 'esci', 'disconnetti', 'elimina', 'cancella', 'annulla iscrizione', 'uitloggen', 'afmelden', 'verwijderen', 'uitschrijven', 'wyloguj', 'usuń', 'çıkış', 'sil', 'đăng xuất', 'xóa',
  'logga ut', 'ta bort', 'radera', 'avprenumerera', 'avsluta prenumeration', 'odhlásit', 'odhlásit se', 'smazat', 'odstranit', 'αποσύνδεση', 'διαγραφή', 'απεγγραφή', 'kijelentkezés', 'törlés', 'leiratkozás', 'deconectare', 'șterge', 'dezabonare', 'выйти', 'удалить', 'отписаться', 'вийти', 'видалити', 'تسجيل الخروج', 'حذف', 'התנתק', 'מחק', 'लॉग आउट', 'हटाएं',
];
const ENDS_WORD = words(ENDS);
const ENDS_INSIDE = new RegExp(['ログアウト', '退会', '削除', '配信停止', '登出', '退出', '删除', '刪除', '退订', '取消訂閱', '로그아웃', '삭제', '구독 취소', '탈퇴', 'ออกจากระบบ', 'ลบ'].map(readAs).join('|'), 'u');
const ENDS_PATH = /^(?:\p{L}+-)?(?:log-?(?:out|off)|sign-?(?:out|off)|unsubscribe|opt-?out|delete|remove|destroy|erase|deactivate|revoke|cancel|terminate|close-account)(?:-\p{L}+)?$/u;
/** Whether a link signs out, unsubscribes, deletes or ends something, by what it says or where it goes. */
export function endsThings(names: readonly string[], address: string): boolean {
  if (names.some((n) => ENDS_WORD.test(readAs(n)) || ENDS_INSIDE.test(readAs(n)))) return true;
  try {
    const url = new URL(address);
    const parts = [...url.pathname.split('/'), ...[...url.searchParams].flat()].map((p) => {
      try {
        return decodeURIComponent(p);
      } catch {
        return p;
      }
    });
    return parts.some((p) => ENDS_PATH.test(hintWords(p).replace(/\.[a-z]{2,5}$/, '').replace(/[^\p{L}]+/gu, '-').replace(/^-|-$/g, '')));
  } catch {
    return false;
  }
}

const SECRET = /token|csrf|xsrf|signature|passw|secret|session|sessid|api-?key|jwt|oauth|credential|(?:^|[^a-z])(?:code|key|auth|authorization|sig|sid|pwd|otp|pin|nonce|ticket|hash|hmac|bearer)(?![a-z])/;
/** Pages that are there to take a secret, and files that are only served when signed. */
const NEEDS_SECRET = /(?:^|[^a-z])(?:verif(?:y|ication)|confirm(?:ation)?|activat(?:e|ion)|reset|recover|invit(?:e|ation)|accept|join|callback|oauth2?|sso|saml|magic|redeem|unlock|approve|login|log-in|signin|sign-in)(?![a-z])/;
/** The address without what looks like a secret; nothing when it means nothing without it. */
export function withoutSecrets(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.username || url.password) return undefined;
  const secret = [...new Set(url.searchParams.keys())].filter((k) => SECRET.test(hintWords(k)));
  const hash = /[=&]/.test(url.hash) && SECRET.test(hintWords(url.hash));
  const matrix = /;[^/]*=/.test(url.pathname) && SECRET.test(hintWords(url.pathname.replace(/^[^;]*/, '')));
  if (!secret.length && !hash && !matrix) return address;
  if (NEEDS_SECRET.test(hintWords(url.pathname)) || secret.some((k) => /(?:^|[^a-z])(?:sig|signature|hmac)(?![a-z])/.test(hintWords(k)))) return undefined;
  for (const k of secret) url.searchParams.delete(k);
  if (hash) url.hash = '';
  if (matrix) url.pathname = url.pathname.replace(/;[^/]*/g, '');
  return url.href;
}

export function judge(f: ControlFacts): Verdict {
  const no = (reason: ClickReason): Verdict => ({ ok: false, reason });
  const name = readAs(f.name);
  if (FIELD_TAGS.test(f.tag) || f.editable || FIELD_ROLES.test(f.role ?? '')) return no('form');
  const href = f.href?.trim();
  if (f.download) return no('acts');
  if (href) {
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(href)?.[1]?.toLowerCase();
    if (scheme === 'javascript') {
      if (!/^javascript:\s*(?:void\s*\(?\s*0\s*\)?)?\s*;?\s*$/i.test(href)) return no('unsure');
    } else if (scheme && !/^https?$/.test(scheme)) return no('address');
    // Another page is a link, never a click. The same page needs more than an address to be a control.
    else if (!href.startsWith('#')) return { ok: false, link: true };
    else if (href.length > 1 && !f.declares) return { ok: false, link: true };
  }
  if (f.inForm) return no('form');
  // More than is looked at may say anything.
  if (f.long) return no('unsure');
  if (/^(submit|reset|image|file)$/.test(f.type ?? '')) return no('form');
  const hints = hintWords(f.hints ?? '');
  const names = [name, ...(f.also ?? []).map(readAs)];
  if (f.consent || names.some((n) => CONSENT.test(n))) return no('consent');
  if (names.some(namesAction)) return no('acts');
  if (ACTS_HINT.test(hints)) return no('acts');
  const readable = /[\p{L}\p{N}]/u.test(name);
  if (!readable && !f.declares && !f.dots && !f.pair && !KNOWN_HINT.test(hints) && !/^[‹›«»<>←→↑↓×✕✖+−–-]{1,2}$/u.test(name)) return no('unsure');
  return { ok: true };
}

/** What a control probably is, to choose what to try first and how to name states. */
export type Kind = 'next' | 'previous' | 'close' | 'dot' | 'tab' | 'toggle' | 'other';
const NEXT = /(?:^|[^\p{L}])(?:next|forward|siguiente|próximo|proximo|suivant|weiter|nächste|successivo|avanti|volgende|berikutnya|selanjutnya|dalej|ileri|sonraki|следующ\p{L}*|вперёд|вперед)(?![\p{L}])|次へ|下一|다음/iu;
const PREVIOUS = /(?:^|[^\p{L}])(?:prev|previous|back|backward|anterior|précédent|precedent|zurück|vorherige\p{L}*|precedente|indietro|vorige|sebelumnya|kembali|wstecz|geri|önceki|предыдущ\p{L}*|назад)(?![\p{L}])|前へ|上一|이전/iu;
const CLOSE = /(?:^|[^\p{L}])(?:close|dismiss|hide|cerrar|fechar|fermer|schließen|schliessen|chiudi|sluiten|tutup|zamknij|kapat|закрыть)(?![\p{L}])|閉じる|关闭|關閉|닫기|^[×✕✖]$/iu;

export function kindOf(f: ControlFacts): Kind {
  const text = readAs(f.name);
  const hints = hintWords(f.hints ?? '');
  if (f.role === 'tab') return f.dots ? 'dot' : 'tab';
  const short = text.length < 40;
  if (/^[›»>→]$/.test(text) || (short && NEXT.test(text))) return 'next';
  if (/^[‹«<←]$/.test(text) || (short && PREVIOUS.test(text))) return 'previous';
  if (short && CLOSE.test(text) && !namesAction(text)) return 'close';
  if (f.dots) return 'dot';
  if (f.declares) return 'toggle';
  if (!text) {
    if (/(?:^|[^a-z])(?:next|arrow-?right|chevron-?right|forward)(?![a-z])/.test(hints)) return 'next';
    if (/(?:^|[^a-z])(?:prev(?:ious)?|arrow-?left|chevron-?left|backward)(?![a-z])/.test(hints)) return 'previous';
    if (/(?:^|[^a-z])(?:close|dismiss)(?![a-z])/.test(hints)) return 'close';
  }
  return 'other';
}
