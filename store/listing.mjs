// The store page of the TV apps, one text per language for both stores. `description`
// takes the store's own name for the TV: Apple rejects a page that names Android.
//
// Never claim that phones install nothing (there is an optional controller app), and
// name the buttons and the Playroom Cup as the game does (public/shared/locales/).
// Both stores show the same pictures, the gallery's store cards: scripts/store-cards.mjs takes
// them in every language, with `captions` on the captioned ones, in the order of the cards
// (the English ones are the cards' own titles).

export const APP_STORE = 'Apple TV';
export const PLAY = 'Android TV';

// The trailer's song is CC BY 4.0, so a page that shows the trailer must name it.
const credit = (music, edited) =>
  `${music}: "Vivacity", Kevin MacLeod (incompetech.com), CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/), ${edited}.`;

const page = (hook, intro, points, close, music) => (tv) =>
  [hook, intro.replace('{tv}', tv), points.map((p) => `• ${p}`).join('\n'), close, music].join('\n\n');

export const LISTING = {
  en: {
    asc: 'en-US', play: 'en-US',
    subtitle: 'Racing game for 1–4 players',
    short: 'Toy car racing for 1 to 4 players. Your phone is the controller.',
    promo: 'One TV, up to 4 players, every phone a controller. Scan the code, pick your car and race. Dodge the bananas, fire a rocket and win the cup.',
    keywords: 'multiplayer,couch,friends,kart,cars,family,split screen,local,phone controller,toy,drift,grand prix',
    news: 'Version 1.0 is here! Tiny Track Party now speaks eleven languages. Your TV and every phone each use their own.',
    description: page(
      'It\'s the last lap, the finish line is in sight, and someone behind you just picked up a rocket.',
      'Tiny Track Party turns your {tv} into a toy car racetrack for 1 to 4 players. Everyone plays on their own phone: scan the QR code on the TV and your phone becomes the controller. No gamepads needed.',
      [
        'Tilt your phone to steer, or switch to buttons. Your car accelerates by itself.',
        'Hold BRAKE to slow down, or tap it in a bend to drift.',
        'Grab boosts, bananas, homing rockets and a monster truck. The further back you are, the bigger the surprises.',
        'Every race has eight cars. CPU racers fill the empty seats, so you can play solo too.',
        'Race 20 tracks in five cups. Earn stars to unlock the Playroom Cup and its loops.'
      ],
      'Free to play, with no ads and no account. You can also play in any web browser at tinytrack.paperballoon.games.',
      credit('Trailer music', 'edited'))
  },
  de: {
    asc: 'de-DE', play: 'de-DE',
    captions: ['Dein Handy ist der Controller', 'Code scannen und mitspielen', '1 bis 4 Spieler'],
    subtitle: 'Autorennen für 1–4 Spieler',
    short: 'Spielzeugauto-Rennen für 1 bis 4 Spieler. Dein Handy ist der Controller.',
    promo: 'Ein Fernseher, bis zu 4 Spieler, jedes Handy ein Controller. Code scannen, Auto wählen, losfahren. Weich den Bananen aus, zünd eine Rakete und hol dir den Cup.',
    keywords: 'rennspiel,multiplayer,partyspiel,kart,freunde,familie,couch,lokal,splitscreen,handy,controller,drift',
    news: 'Version 1.0 ist da! Tiny Track Party gibt es jetzt auf Deutsch. Fernseher und Handys richten sich jeweils nach ihrer eingestellten Sprache.',
    description: page(
      'Letzte Runde, das Ziel ist schon in Sicht, und hinter dir hat gerade jemand eine Rakete eingesammelt.',
      'Tiny Track Party macht dein {tv} zur Spielzeugauto-Rennstrecke für 1 bis 4 Spieler. Alle spielen mit dem eigenen Handy: QR-Code auf dem Fernseher scannen, und das Handy wird zum Controller. Gamepads brauchst du keine.',
      [
        'Neig dein Handy zum Lenken oder nimm die Tasten. Gas gibt dein Auto von selbst.',
        'Halte BREMSE gedrückt, um langsamer zu werden, oder tipp sie in der Kurve an, um zu driften.',
        'Sammle Turbos, Bananen, Zielsuchraketen und einen Monstertruck. Je weiter hinten du liegst, desto größer die Überraschung.',
        'In jedem Rennen fahren acht Autos. Freie Plätze übernehmen Bots, du kannst also auch allein spielen.',
        '20 Strecken in fünf Cups. Sammle Sterne und schalte den Spielzeug-Cup mit seinen Loopings frei.'
      ],
      'Kostenlos spielbar, ohne Werbung und ohne Konto. Du kannst auch direkt im Browser spielen: tinytrack.paperballoon.games.',
      credit('Musik im Trailer', 'bearbeitet'))
  },
  fr: {
    asc: 'fr-FR', play: 'fr-FR',
    captions: ['Ton téléphone, ta manette', 'Scanne le code pour jouer', '1 à 4 joueurs'],
    subtitle: 'Course auto, 1 à 4 joueurs',
    short: 'Courses de petites voitures pour 1 à 4 joueurs. Ton téléphone, ta manette.',
    promo: 'Une télé, jusqu’à 4 joueurs, et chaque téléphone devient une manette. Scanne le code, choisis ta voiture et fonce. Évite les bananes, tire une fusée et gagne la coupe.',
    keywords: 'multijoueur,jeu,soirée,kart,voiture,famille,amis,canapé,local,écran partagé,manette,jouet,drift',
    news: 'La version 1.0 est là ! Tiny Track Party est maintenant en français. Sur la télé et sur chaque téléphone, le jeu suit la langue de l’appareil.',
    description: page(
      'Dernier tour, l’arrivée est en vue, et quelqu’un derrière toi vient de ramasser une fusée.',
      'Tiny Track Party transforme ton {tv} en circuit de petites voitures pour 1 à 4 joueurs. Chacun joue avec son propre téléphone : scanne le QR code affiché sur la télé et ton téléphone devient ta manette. Pas besoin d’autre manette.',
      [
        'Incline ton téléphone pour tourner, ou passe aux boutons. Ta voiture accélère toute seule.',
        'Maintiens FREIN enfoncé pour ralentir, ou touche-le dans un virage pour déraper.',
        'Attrape des turbos, des bananes, des fusées à tête chercheuse et un monster truck. Plus tu es loin derrière, plus la surprise est grosse.',
        'Huit voitures à chaque course. Des bots prennent les places libres : tu peux aussi jouer en solo.',
        '20 circuits répartis en cinq coupes. Gagne des étoiles pour débloquer la Coupe Jouets et ses loopings.'
      ],
      'Jouable gratuitement, sans publicité et sans compte. Tu peux aussi jouer dans n’importe quel navigateur sur tinytrack.paperballoon.games.',
      credit('Musique de la bande-annonce', 'modifiée'))
  },
  es: {
    asc: 'es-ES', play: 'es-ES',
    captions: ['Tu teléfono es el mando', 'Escanea el código para unirte', 'De 1 a 4 jugadores'],
    subtitle: 'Carreras, 1 a 4 jugadores',
    short: 'Carreras de coches de juguete para 1 a 4 jugadores. Tu teléfono es el mando.',
    promo: 'Una tele, hasta 4 jugadores y cada teléfono es un mando. Escanea el código, elige tu coche y a correr. Esquiva los plátanos, lanza un cohete y gana la copa.',
    keywords: 'multijugador,coches,autos,kart,fiesta,familia,amigos,sofá,local,pantalla dividida,mando,derrape',
    news: '¡Llega la versión 1.0! Tiny Track Party ya está en español. El juego se adapta al idioma de la tele y al de cada teléfono.',
    description: page(
      'Última vuelta, la meta ya se ve y alguien detrás de ti acaba de recoger un cohete.',
      'Tiny Track Party convierte tu {tv} en un circuito de coches de juguete para 1 a 4 jugadores. Cada uno juega con su propio teléfono: escanea el código QR de la tele y tu teléfono será el mando. No hacen falta otros mandos.',
      [
        'Inclina el teléfono para girar o usa los botones. Tu coche acelera solo.',
        'Mantén pulsado FRENO para ir más despacio o tócalo en una curva para derrapar.',
        'Consigue turbos, plátanos, cohetes teledirigidos y un monster truck. Cuanto más atrás vayas, mayor será la sorpresa.',
        'En cada carrera corren ocho coches. Los bots ocupan los puestos libres, así que también puedes jugar en solitario.',
        '20 circuitos en cinco copas. Gana estrellas para desbloquear la Copa Juguetes y sus loopings.'
      ],
      'Juega gratis, sin anuncios y sin cuenta. También puedes jugar en tinytrack.paperballoon.games desde cualquier navegador.',
      credit('Música del tráiler', 'editada'))
  },
  it: {
    asc: 'it', play: 'it-IT',
    captions: ['Il tuo telefono è il controller', 'Scansiona il codice per giocare', 'Da 1 a 4 giocatori'],
    subtitle: 'Gare d’auto, 1–4 giocatori',
    short: 'Gare di macchinine per 1-4 giocatori. Il tuo telefono è il controller.',
    promo: 'Una TV, fino a 4 giocatori e ogni telefono è un controller. Scansiona il codice, scegli l’auto e corri. Schiva le banane, lancia un razzo e vinci la coppa.',
    keywords: 'multiplayer,corse,macchinine,kart,giochi,famiglia,amici,divano,locale,schermo diviso,telefono,drift',
    news: 'È arrivata la versione 1.0! Tiny Track Party ora è in italiano. La TV e ogni telefono usano la propria lingua.',
    description: page(
      'Ultimo giro, il traguardo è in vista e qualcuno dietro di te ha appena preso un razzo.',
      'Tiny Track Party trasforma la tua {tv} in una pista di macchinine per 1-4 giocatori. Ognuno gioca con il proprio telefono: scansiona il codice QR sulla TV e il telefono diventa il controller. Non servono gamepad.',
      [
        'Inclina il telefono per sterzare oppure usa i pulsanti. L’auto accelera da sola.',
        'Tieni premuto FRENO per rallentare o toccalo in curva per andare in drift.',
        'Raccogli turbo, banane, razzi teleguidati e un monster truck. Più sei indietro, più grande è la sorpresa.',
        'In ogni gara corrono otto auto. I posti liberi vanno ai bot, quindi puoi giocare anche in solitaria.',
        '20 piste in cinque coppe. Guadagna stelle per sbloccare la Coppa Balocchi e i suoi giri della morte.'
      ],
      'Gioca gratis, senza pubblicità e senza account. Puoi giocare anche in qualsiasi browser su tinytrack.paperballoon.games.',
      credit('Musica del trailer', 'modificata'))
  },
  pt: {
    asc: 'pt-BR', play: 'pt-BR',
    captions: ['Seu celular é o controle', 'Escaneie o código para entrar', 'De 1 a 4 jogadores'],
    subtitle: 'Corrida para 1–4 jogadores',
    short: 'Corrida de carrinhos para 1 a 4 jogadores. Seu celular é o controle.',
    promo: 'Uma TV, até 4 jogadores e cada celular vira controle. Escaneie o código, escolha seu carro e corra. Desvie das bananas, dispare um foguete e ganhe a copa.',
    keywords: 'multiplayer,carros,carrinho,kart,festa,família,amigos,sofá,local,tela dividida,celular,drift',
    news: 'A versão 1.0 chegou! Tiny Track Party agora está em português. A TV e cada celular usam o próprio idioma.',
    description: page(
      'Última volta, a chegada já está à vista e alguém logo atrás acabou de pegar um foguete.',
      'Tiny Track Party transforma sua {tv} em uma pista de carrinhos para 1 a 4 jogadores. Cada um joga com o próprio celular: escaneie o QR code na TV e o celular vira o controle. Não precisa de outro controle.',
      [
        'Incline o celular para virar ou use os botões. O carro acelera sozinho.',
        'Mantenha FREIO pressionado para ir mais devagar ou toque nele na curva para fazer drift.',
        'Pegue turbos, bananas, foguetes teleguiados e um monster truck. Quanto mais para trás você estiver, maior a surpresa.',
        'Toda corrida tem oito carros. Os bots ocupam as vagas livres, então dá para jogar sozinho também.',
        'São 20 pistas em cinco copas. Ganhe estrelas para desbloquear a Copa Brinquedos e seus loopings.'
      ],
      'Jogue de graça, sem anúncios e sem criar conta. Você também pode jogar em tinytrack.paperballoon.games, em qualquer navegador.',
      credit('Música do trailer', 'editada'))
  },
  tr: {
    asc: 'tr', play: 'tr-TR',
    captions: ['Kumanda senin telefonun', 'Katılmak için kodu tara', '1-4 oyuncu'],
    subtitle: '1–4 kişilik araba yarışı',
    short: '1-4 kişilik oyuncak araba yarışı. Kumanda senin telefonun.',
    promo: 'Tek TV, en fazla 4 oyuncu, her telefon bir kumanda. Kodu tara, arabanı seç ve yarış. Muzlardan kaç, roketi ateşle, kupayı kazan.',
    keywords: 'çok oyunculu,yarış,oyuncak,kart,parti oyunu,aile,arkadaş,kumanda,bölünmüş ekran,telefon,drift',
    news: 'Sürüm 1.0 yayında! Tiny Track Party artık Türkçe. TV ve her telefon kendi dilini kullanır.',
    description: page(
      'Son tur, bitiş çizgisi göründü ve arkandaki biri az önce bir roket kaptı.',
      'Tiny Track Party, {tv} cihazını 1-4 kişilik bir oyuncak araba pistine çevirir. Herkes kendi telefonuyla oynar: TV’deki QR kodunu tara, telefonun kumandaya dönüşsün. Oyun koluna gerek yok.',
      [
        'Dönmek için telefonunu eğ ya da tuşlara geç. Araban kendiliğinden hızlanır.',
        'Yavaşlamak için FREN tuşunu basılı tut, drift yapmak için virajda aynı tuşa dokun.',
        'Turbo, muz, güdümlü roket ve canavar kamyon kap. Ne kadar gerideysen sürpriz o kadar büyük.',
        'Her yarışta sekiz araba var. Boş yerleri botlar doldurur, yani tek başına da oynayabilirsin.',
        'Beş kupada 20 pist. Yıldız topla, looping’li Oyuncak Kupası’nın kilidini aç.'
      ],
      'Oynaması ücretsiz; reklam yok, hesap yok. Dilediğin tarayıcıda tinytrack.paperballoon.games adresini açarak da oynayabilirsin.',
      credit('Fragman müziği', 'düzenlendi'))
  },
  ru: {
    asc: 'ru', play: 'ru-RU',
    captions: ['Телефон вместо геймпада', 'Сканируй код и играй', 'От 1 до 4 игроков'],
    subtitle: 'Гонки для 1–4 игроков',
    short: 'Гонки на игрушечных машинках для 1–4 игроков. Телефон вместо геймпада.',
    promo: 'Один телевизор, до 4 игроков, и каждый телефон становится геймпадом. Сканируй код, выбирай машину и гоняй. Объезжай бананы, запускай ракету и бери кубок.',
    keywords: 'мультиплеер,машинки,картинг,вечеринка,семья,друзья,на двоих,телефон,геймпад,дрифт,сплитскрин',
    news: 'Вышла версия 1.0! Tiny Track Party теперь на русском. У телевизора и у каждого телефона может быть свой язык.',
    description: page(
      'Последний круг, финиш уже виден, а кто-то позади только что подобрал ракету.',
      'Tiny Track Party превращает {tv} в трассу для игрушечных машинок на 1–4 игроков. Каждый играет со своего телефона: сканируй QR-код на экране телевизора, и телефон станет геймпадом. Другие геймпады не нужны.',
      [
        'Наклоняй телефон, чтобы рулить, или переключись на кнопки. Машина разгоняется сама.',
        'Удерживай ТОРМОЗ, чтобы сбавить скорость, или коротко нажми его в повороте, чтобы уйти в дрифт.',
        'Собирай турбо, бананы, самонаводящиеся ракеты и монстр-трак. Чем сильнее ты отстаёшь, тем крупнее сюрприз.',
        'В каждой гонке восемь машин. Свободные места займут боты, так что можно играть и одному.',
        '20 трасс в пяти кубках. Собирай звёзды, чтобы открыть Кубок игрушек с мёртвыми петлями.'
      ],
      'Играть можно бесплатно, без рекламы и без аккаунта. Игра работает и в браузере: tinytrack.paperballoon.games.',
      credit('Музыка в трейлере', 'отредактировано'))
  },
  zh: {
    asc: 'zh-Hans', play: 'zh-CN',
    captions: ['手机就是手柄', '扫码加入', '1–4 人同玩'],
    subtitle: '1–4 人同屏玩具赛车',
    short: '1–4 人玩具赛车，手机就是手柄。',
    promo: '一台电视，最多 4 位玩家，人人用手机当手柄。扫码、选车，马上开跑！躲开香蕉，发射火箭，赢下奖杯。',
    keywords: '多人,双人,派对,聚会,亲子,卡丁车,玩具车,漂移,分屏,朋友,家庭,手机,手柄,电视,竞速,休闲',
    news: '1.0 版本正式上线！Tiny Track Party 现已支持简体中文。电视和每部手机上的游戏界面都会跟随各自的语言设置。',
    description: page(
      '最后一圈，终点就在眼前，而你身后有人刚刚捡到了一枚火箭。',
      'Tiny Track Party 把你的 {tv} 变成 1–4 人的玩具赛车场。每个人都用自己的手机玩：扫描电视上的二维码，手机就成了手柄，不需要另备手柄。',
      [
        '倾斜手机来转向，也可以改用按键。赛车会自动加速。',
        '按住“刹车”减速，过弯时点一下就能漂移。',
        '抢加速道具、香蕉、追踪火箭和大脚车。越落后，惊喜越大。',
        '每场比赛有八辆车。空位由电脑车手补上，一个人也能玩。',
        '五个杯赛，共 20 条赛道。收集星星，解锁玩具杯，挑战 360° 回环。'
      ],
      '免费游玩，无广告，无需注册账号。也可以用任意浏览器打开 tinytrack.paperballoon.games 来玩。',
      credit('预告片音乐', '有剪辑'))
  },
  ja: {
    asc: 'ja', play: 'ja-JP',
    captions: ['スマホがコントローラー', 'コードをスキャンして参加', '1〜4人で遊べる'],
    subtitle: '1〜4人で遊べるミニカーレース',
    short: '1〜4人で遊べるミニカーレース。スマホがコントローラーになる。',
    promo: 'テレビ1台、最大4人、スマホがコントローラー。コードをスキャンしてクルマを選んだら、さっそくレース。バナナをよけて、ロケットを撃って、カップを勝ち取ろう。',
    keywords: 'レーシング,マルチプレイ,パーティー,カート,2人,多人数,車,対戦,友達,家族,スマホ,コントローラー,画面分割,ドリフト,テレビ,おもちゃ',
    news: 'バージョン1.0になりました！Tiny Track Partyが日本語に対応しました。テレビもスマホも、それぞれの言語で表示されます。',
    description: page(
      '最終ラップ、ゴールはもう目の前。そのとき、後ろの誰かがロケットを手に入れた。',
      'Tiny Track Partyで、{tv}が1〜4人で遊べるミニカーのサーキットに早変わり。コントローラーはみんなのスマホ。テレビのQRコードをスキャンして参加しよう。ゲームパッドはいらない。',
      [
        'スマホを傾けてハンドル操作。ボタン操作にも切り替えられる。アクセルは自動。',
        '「ブレーキ」は長押しで減速、コーナーでタップすればドリフト。',
        'ターボ、バナナ、追尾ロケット、モンスタートラックをゲット。後ろにいるほど、すごいアイテムが出やすい。',
        'どのレースも8台で勝負。空き枠にはCPUが入るので、ひとりでも遊べる。',
        '5つのカップに全20コース。星を集めて、ループが待つ「おもちゃカップ」を解放しよう。'
      ],
      '無料でプレイ可能。広告なし、アカウント登録不要。tinytrack.paperballoon.games ならブラウザでも遊べる。',
      credit('トレーラーの音楽', '編集あり'))
  },
  ko: {
    asc: 'ko', play: 'ko-KR',
    captions: ['휴대폰이 컨트롤러', '코드를 스캔해서 참가', '1~4명이 함께'],
    subtitle: '1~4명이 즐기는 장난감 자동차 경주',
    short: '1~4명이 함께하는 장난감 자동차 레이스. 휴대폰이 컨트롤러예요.',
    promo: 'TV 한 대, 최대 4명, 휴대폰이 곧 컨트롤러예요. 코드를 스캔하고 차를 고르면 바로 출발! 바나나를 피하고, 로켓을 쏘고, 컵을 차지하세요.',
    keywords: '레이싱,멀티플레이,파티게임,2인용,카트,미니카,드리프트,친구,가족,로컬,화면분할,휴대폰,컨트롤러,TV',
    news: '1.0 버전이 나왔어요! Tiny Track Party가 이제 한국어를 지원해요. TV와 각 휴대폰의 언어 설정에 맞춰 게임이 표시돼요.',
    description: page(
      '마지막 바퀴, 결승선이 눈앞인데 뒤에서 누군가 방금 로켓을 손에 넣었어요.',
      'Tiny Track Party는 {tv}를 1~4명이 즐기는 장난감 자동차 경주장으로 바꿔 줘요. 모두 자기 휴대폰으로 플레이해요. TV의 QR 코드를 스캔하면 휴대폰이 컨트롤러가 돼요. 게임패드는 필요 없어요.',
      [
        '휴대폰을 기울여 운전하거나 버튼으로 바꿔 보세요. 가속은 자동이에요.',
        '‘브레이크’를 길게 누르면 감속, 커브에서 탭하면 드리프트.',
        '부스터, 바나나, 유도 로켓, 몬스터 트럭을 획득하세요. 뒤처질수록 더 강력한 아이템이 나와요.',
        '레이스마다 차 여덟 대가 달려요. 빈자리는 CPU가 채우니 혼자서도 즐길 수 있어요.',
        '다섯 개 컵, 20개 트랙. 별을 모아 루프가 있는 장난감 컵을 잠금 해제하세요.'
      ],
      '광고 없이 무료로 플레이할 수 있고 계정도 필요 없어요. tinytrack.paperballoon.games에서 브라우저로도 즐길 수 있어요.',
      credit('트레일러 음악', '편집함'))
  }
};
