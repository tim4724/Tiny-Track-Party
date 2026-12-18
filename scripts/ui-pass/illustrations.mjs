// Flat menu artwork. Opaque shapes and a small set of inks keep the same
// illustration readable from a room-sized podium down to a lobby marker.
const svg = (width,height,content) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" fill="none" stroke-linecap="round" stroke-linejoin="round">${content}</svg>`;
const instance = (content,x,y,scale=1) => `<g transform="translate(${x} ${y}) scale(${scale})">${content}</g>`;

function wheel(x,y,k=1) {
  return instance(`
    <path d="M3-29-12-32C-25-35-36-21-36-4S-26 24-16 26L0 29Z" fill="#435574"/>
    <ellipse rx="23" ry="29" fill="#253952"/>
    <ellipse rx="14.8" ry="19" fill="#f3f8ff"/>
    <ellipse cx="-2.6" cy="-1" rx="11" ry="14.4" fill="#b9cde0"/>
    <ellipse cx="1" rx="5.6" ry="7.5" fill="#517294"/>
  `,x,y,k);
}
function wing(tone,top,tip) {
  return `
    <path d="M163 28V12L175 14V40M203 46V23L215 26V50" fill="#516988"/>
    <path d="M146 9 166 4 232 17 212 23Z" fill="${top}"/>
    <path d="M146 9 212 22 232 17V26L212 32 146 18Z" fill="${tone}"/>
    <path d="M146 9 166 4V12L146 18M211 22 232 17V26L211 32Z" fill="${tip}"/>
  `;
}
// The car on the left of the podium faces the winner. Keep its number legible.
const doorSeven = reverse => `<g transform="translate(162.6 90) skewY(-14) scale(${reverse?-.86:.86} .86)">
  <ellipse rx="14.3" ry="15.8" fill="#fffdf3"/>
  <path d="M-6-9H8V-5L0 10H-6L2-4H-7Z" fill="#192d4a"/>
</g>`;
const bumper='<path d="M10 104 94 122 101 118V125L95 130 10 112Z" fill="#7389a0"/><path d="M10 104 15 101 101 118 94 123Z" fill="#c6d6e0"/>';

function dash(reverse=false) {
  return svg(246,152,`
    ${wheel(43,95,.95)}
    ${wheel(135,69,.9)}
    ${wing('#10b37b','#64e9ac','#ffb43f')}
    <path d="M16 83 145 46 220 61V91L95 126 16 109Z" fill="#08795d"/>
    <path d="M16 83 95 99 220 61 147 46Z" fill="#55df9f"/>
    <path d="M16 83 95 99 95 120 16 104Z" fill="#19bf80"/>
    <path d="M95 99 220 61 220 86 95 121Z" fill="#0aaa75"/>
    <path d="M113 107 211 78V83L113 112Z" fill="#ffbf3e"/>
    <path d="M106 32 142 22 198 34 162 44Z" fill="#64e3a9"/>
    <path d="M114 31 149 22 157 24 122 33ZM125 34 160 25 165 26 130 35Z" fill="#fffffc"/>
    <path d="M76 65 106 32 162 44 150 81Z" fill="#396588"/>
    <path d="M150 81 162 44 198 34 206 63Z" fill="#234260"/>
    <path d="M48 77 63 72 92 78 77 84Z" fill="#354c69"/>
    <path d="M49 73 64 68 93 74 78 79Z" fill="#829caf"/>
    <path d="M49 73 78 79 78 84 49 78Z" fill="#526f8a"/>
    <path d="M24 89 87 102V117L24 104Z" fill="#38536b"/>
    <path d="M18 86 31 89V104L18 101ZM81 99 95 102V116L81 113Z" fill="#fffde8"/>
    ${bumper}${doorSeven(reverse)}
    ${wheel(214,83)}${wheel(123,111,1.08)}
  `);
}
function bolt() {
  return svg(246,152,`
    ${wheel(47,97,.94)}${wheel(136,70,.94)}
    ${wing('#f63e27','#ff7859','#fff1d2')}
    <path d="M10 102 73 75 182 47 220 57V84L96 124 10 110Z" fill="#b62b27"/>
    <path d="M10 98 68 70 175 44 220 55 95 114Z" fill="#ff7855"/>
    <path d="M95 114 155 85 220 55V82L95 120Z" fill="#ec4228"/>
    <path d="M10 98 95 114V123L10 106Z" fill="#d33a2a"/>
    <path d="M64 74 95 57 164 72 143 91Z" fill="#ff6341"/>
    <path d="M85 62 110 30 157 39 134 72Z" fill="#3c6789"/>
    <path d="M134 72 157 39 183 32 196 56Z" fill="#203e62"/>
    <path d="M110 30 139 23 183 32 157 39Z" fill="#ff5430"/>
    <path d="M160 75 190 66V70L160 79Z" fill="#fffef3"/>
    <path d="M156 84 201 70 165 89Z" fill="#ffc849"/>
    <path d="M47 88 64 81 88 86 72 93Z" fill="#fff"/>
    <path d="M11 103 95 120 95 125 11 109Z" fill="#b82220"/>
    <path d="M14 94 23 96V105L14 103ZM26 96 34 98V107L26 105ZM67 104 75 106V115L67 113ZM78 106 87 108V117L78 115Z" fill="#fffde7"/>
    <path d="M4 108 94 126 100 123V130L94 133 4 115Z" fill="#536f8c"/>
    ${wheel(215,84,1.05)}${wheel(122,112,1.03)}
  `);
}
function carve() {
  return svg(246,152,`
    ${wheel(44,95)}${wheel(140,72)}
    ${wing('#3d70d4','#719dff','#3e73ca')}
    <path d="M15 83 143 44 223 62V90L95 125 15 110Z" fill="#2451b3"/>
    <path d="M15 82 143 44 223 62 95 99Z" fill="#719eff"/>
    <path d="M15 82 95 99V120L15 104Z" fill="#578afa"/>
    <path d="M95 99 223 62V87L95 123Z" fill="#3868db"/>
    <path d="M77 64 99 30 164 43 152 80Z" fill="#42688a"/>
    <path d="M152 80 164 43 194 35 211 63Z" fill="#214361"/>
    <path d="M99 30 131 21 194 35 164 43Z" fill="#709bfb"/>
    <path d="M77 64 151 80 155 84 68 67Z" fill="#345fb5"/>
    <path d="M42 88 87 73 97 76 52 90ZM58 91 103 77 113 79 68 93ZM118 34 150 25 159 27 128 36ZM133 37 165 28 174 30 143 39Z" fill="white"/>
    <path d="M42 88 52 90V111L42 109ZM58 91 68 93V114L58 112Z" fill="white"/>
    <path d="M151 83 182 74V100L151 109Z" fill="#fff"/>
    <path d="M17 86 28 89V102L17 99ZM31 89 41 91V105L31 103ZM69 97 79 99V113L69 111ZM82 100 93 102V116L82 114Z" fill="#fffde4"/>
    ${bumper}${wheel(214,83,1.04)}${wheel(122,112,1.05)}
  `);
}
function rumble() {
  return svg(246,152,`
    ${wheel(41,95,1.07)}${wheel(135,66)}
    <ellipse cx="201" cy="48" rx="23" ry="29" transform="rotate(-32 201 48)" fill="#435574"/>
    <ellipse cx="197" cy="52" rx="23" ry="29" transform="rotate(-32 197 52)" fill="#233752"/>
    <path d="M15 77 140 38 216 55V89L90 126 15 110Z" fill="#6d38b5"/>
    <path d="M15 77 134 41 216 55 91 94Z" fill="#be87ff"/>
    <path d="M91 94 216 55V89L91 126Z" fill="#8f4cdd"/>
    <path d="M15 77 91 94V121L15 106Z" fill="#a963f3"/>
    <path d="M88 60 136 46 182 56 136 70Z" fill="#584582"/>
    <path d="M144 66V45L159 41V62ZM115 46V26L130 22V42Z" fill="#7f9bbb"/>
    <path d="M144 45 178 53V74L144 66ZM115 26 148 34V54L115 46Z" fill="#b2c8e1"/>
    <path d="M144 45 159 41 192 49 178 53ZM115 26 130 22 164 30 148 34Z" fill="#e1edff"/>
    <path d="M178 53 192 49V70L178 74ZM148 34 164 30V50L148 54Z" fill="#7892b6"/>
    <path d="M70 63V31L142 46V79Z" fill="#bfe7ff"/>
    <path d="M70 63V31L142 46V79L70 63Z" stroke="#607da1" stroke-width="5"/>
    <path d="M144 82 183 70V76L144 88Z" fill="#fcd9ff"/>
    <path d="M30 89 78 99V115L30 105Z" fill="#525580"/>
    <path d="M40 95 40 104M49 97 49 106M58 99 58 108M67 101 67 110" stroke="#a3a5bb" stroke-width="4"/>
    <path d="M16 82 29 85V101L16 98ZM78 95 91 98V114L78 111Z" fill="#fffde5"/>
    ${bumper}${wheel(214,83,1.15)}${wheel(121,112,1.15)}
  `);
}


// The cups keep one horizon and a common oval footprint. Their silhouettes,
// not the tint of the tile, identify each setting at the smallest size.
const landscape = content => svg(216,166,content);
function ground(edge,fill) {
  return `<ellipse cx="108" cy="134" rx="103" ry="27" fill="${edge}"/>
    <ellipse cx="108" cy="129" rx="100" ry="24" fill="${fill}"/>`;
}
const palm=`<path d="M-5 75Q-11 38 1-3L6 0Q-4 36 7 74Z" fill="#bd7745"/>
  <path d="M1 0Q-25-38-47-2Q-22-12 1 4M0 0Q22-34 46-5Q28-10 0 5" fill="#0b9a65"/>
  <path d="M2-3Q-7-27-35-32Q-9-42 6-14Q31-39 49-20Q26-25 2-3" fill="#34cb78"/>
  <path d="M2-4Q-28-14-36 24Q-18 5 2 3Q21 5 35 28Q35-7 2-4" fill="#23b969"/>
  <circle cx="0" cy="3" r="5" fill="#875237"/><circle cx="9" cy="4" r="4.3" fill="#ab673f"/>`;
function beach() {
  return landscape(`
    ${ground('#2bc7ce','#87e8e1')}
    <ellipse cx="107" cy="126" rx="90" ry="21" fill="#ffda91"/>
    <ellipse cx="125" cy="121" rx="59" ry="14" fill="#98d866"/>
    ${instance(palm,52,58,.95)}
    <path d="M127 98H170V125H127Z" fill="#fff6da"/>
    <path d="M155 98 173 87 185 99V124L155 126Z" fill="#eacb9f"/>
    <path d="M122 101 131 86 177 86 165 101Z" fill="#ff503c"/>
    <path d="M165 101 177 86 187 101" fill="#d43429"/>
    <path d="M89 123 98 46H121L131 123Z" fill="#fff"/>
    <path d="M95 70 98 46H121L124 70ZM92 100 93.5 84H125.5L127.8 100Z" fill="#fa4b32"/>
    <path d="M89 125V118H131V125Z" fill="#3493bb"/>
    <path d="M116 47 121 47 131 118H121Z" fill="#ffba86" fill-opacity=".41"/>
    <path d="M94 30H125V49H94Z" fill="#28425e"/>
    <path d="M100 32H108V43H100ZM112 32H119V43H112Z" fill="#fff5a8"/>
    <path d="M110 8V23" stroke="#30455b" stroke-width="4"/>
    <path d="M89 31 109 14 130 31Z" fill="#ff4c34"/>
    <path d="M90 47H130" stroke="#16506e" stroke-width="6"/>
    <path d="M105 118V112A5 5 0 0 1 115 112V118" fill="#354a69"/>
    ${instance(palm,179,93,.51)}
    <path d="M48 139h16m5-4h5m48 13h18m5-5h7" stroke="#fff9dc" stroke-width="3"/>
  `);
}

const pine=`<path d="M-4-1H4V-20H-4Z" fill="#82504a"/>
  <path d="M0-76-17-44H-11L-22-27H-15L-28-9H28L15-27H22L11-44H17Z" fill="#149777"/>
  <path d="M0-82-17-53-4-56 4-52 17-54ZM-14-39-21-32H21L15-39ZM-22-21-30-14H30L22-21Z" fill="#fff"/>`;
function snow() {
  return landscape(`
    ${ground('#7bb9f4','#dbf3ff')}
    <path d="M26 122 67 34Q70 29 74 35L114 122Z" fill="#80b3e8"/>
    <path d="M103 123 147 24Q150 20 154 25L192 122Z" fill="#629bd9"/>
    <path d="M51 69 67 34Q70 29 74 35L91 70 77 63 71 72 62 63ZM133 54 147 24Q150 20 154 25L168 60 153 53 147 62 141 55Z" fill="#fff" stroke="#bfdffe" stroke-width="3"/>
    <path d="M52 124 102 11Q106 4 110 11L159 124Z" fill="#a6d9fc"/>
    <path d="M108 12 159 124H116Z" fill="#719ee3"/>
    <path d="M79 64 102 11Q106 4 110 11L132 60 112 54 103 66 96 54Z" fill="white" stroke="#bfdffe" stroke-width="3"/>
    <path d="M26 126Q54 111 90 121T178 122Q158 149 76 147Z" fill="white"/>
    ${instance(pine,35,131,.72)}${instance(pine,172,132,1)}${instance(pine,140,136,.69)}
    <g transform="translate(82 128)">
      <path d="M-23-32-37-42M19-30 34-33" stroke="#874e30" stroke-width="4"/>
      <circle r="21" cy="-7" fill="#c6e4ff"/>
      <circle r="19.3" cy="-9" fill="#fff"/>
      <circle r="15" cy="-34" fill="#fff"/>
      <circle cx="-5" cy="-35" r="1.8" fill="#263951"/><circle cx="5" cy="-35" r="1.8" fill="#263951"/>
      <path d="M3-32 19-28 3-27Z" fill="#ff8324"/>
      <path d="M-16-22H15M8-22V-11" stroke="#f25341" stroke-width="6"/>
      <path d="M-10-47V-61H10V-47ZM-15-47H16" stroke="#283c5a" stroke-width="4" fill="#283c5a"/>
      <circle cy="-11" r="2" fill="#263951"/><circle cy="-2" r="2" fill="#263951"/>
    </g>
  `);
}
function tree(x,y,k,light,dark) {
  return instance(`<path d="M-4 0H4L3-57H-2Z" fill="#a15f37"/>
    <circle cx="10" cy="-49" r="22" fill="${dark}"/>
    <circle cx="-10" cy="-51" r="22" fill="${light}"/>
    <circle cx="3" cy="-66" r="21" fill="${light}"/>`,x,y,k);
}
function backyard() {
  return landscape(`
    ${ground('#60bb67','#a9e967')}
    ${tree(44,125,.86,'#20b77c','#079866')}
    ${tree(174,122,.78,'#f9a2c3','#ed769a')}
    <path d="M79 129 92 48H126L140 129Z" fill="#fffae9"/>
    <path d="M111 49 126 49 140 129H121Z" fill="#ffdb9c"/>
    <path d="M83 51 108 25 135 51Z" fill="#eb4234"/>
    <path d="M76 104H142" stroke="#376caa" stroke-width="6"/>
    <path d="M90 128V119Q98 107 106 119V128Z" fill="#426486"/>
    <path d="M105 77h8v13h-8Z" fill="#4178ad"/>
    <g transform="translate(109 61) rotate(-36)">
      ${[0,90,180,270].map(a=>`<g transform="rotate(${a})">
        <path d="M0 0V-64" stroke="#be5439" stroke-width="5"/>
        <path d="M-12-63H5V-20H-12Z" fill="#ff5c32"/>
        <path d="M-10-54H3V-26H-10Z" fill="#ffeda9"/>
      </g>`).join('')}
      <circle r="11" fill="#f3412b"/><circle r="5" fill="white"/>
    </g>
    <path d="M27 130H82M39 121V139M64 121V139M132 134H186M145 125V143M171 125V143" stroke="#fff" stroke-width="5"/>
  `);
}
function cactus(x,y,k) {
  return instance(`<path d="M0 0V-74M0-30Q-18-28-18-40V-55M0-43Q17-41 17-52V-63"
      stroke="#10926e" stroke-width="10"/><path d="M-2-42V-72" stroke="#3bca86" stroke-width="5"/>`,x,y,k);
}
function mesa(x,y,k) {
  return instance(`<path d="M-38 0-22-42-17-73-10-106H14L18-75 22-49 37 0Z" fill="#e85a38"/>
    <path d="M-16-74-11-106H15L9-74ZM-22-45 20-46 24-33-26-33ZM-30-24H17L12-8H-35Z" fill="#ff9952"/>
    <path d="M9-105H15L18-75 22-49 37 0H19L11-36Z" fill="#bd4834"/>
    <path d="M-12-104H16" stroke="#ffc679" stroke-width="6"/>`,x,y,k);
}
function canyon() {
  return landscape(`
    ${ground('#ed7752','#ffc478')}
    ${mesa(49,120,.72)}${mesa(123,123,.76)}${mesa(92,125,1.08)}
    <path d="M28 136 62 131 72 138 88 135 96 142H30ZM128 135 149 126 173 135Z" fill="#e98042"/>
    ${cactus(49,132,.56)}${cactus(164,130,1.01)}
    <path d="M98 140h13m64-6h8" stroke="#fff0bc" stroke-width="4"/>
  `);
}
function playroom() {
  const block=(x,y,k,color)=>instance(`<path d="M-17 0V-52H17V0Z" fill="#ffbb50"/>
    <path d="M-16-24H16V-21H-16ZM0-83V-98H-18L-12-91-18-84H0Z" fill="${color}"/>
    <path d="M0-99V-72" stroke="#335176" stroke-width="3"/>
    <path d="M-24-52 0-82 24-52Z" fill="${color}"/>
    <path d="M-6-34V-39A6 6 0 0 1 6-39V-34Z" fill="#385177"/>`,x,y,k);
  return landscape(`
    ${ground('#5e93ed','#ff9365')}
    ${block(45,126,.86,'#f6503e')}${block(102,113,1,'#406fde')}${block(169,127,1.02,'#fa4a2e')}
    <path d="M53 88H163V138H53Z" fill="#ffe1a0"/>
    <path d="M53 86H163V94H53ZM55 75H72V87H55ZM80 75H97V87H80ZM105 75H122V87H105ZM130 75H147V87H130Z" fill="#fa5b32"/>
    <path d="M93 138V119A18 18 0 0 1 129 119V138Z" fill="#d9473c"/>
    <path d="M100 138V119A11 11 0 0 1 122 119V138Z" fill="#364976"/>
    ${block(70,139,.75,'#19b989')}${block(147,139,.69,'#457de8')}
    <path d="M29 121H57V144H29Z" fill="#5c84f4"/><path d="M36 138 42 127 49 138M40 134H45" stroke="white" stroke-width="3"/>
  `);
}
function trophy() {
  return svg(174,174,`<g transform="rotate(-8 87 87)">
    <path d="M49 35H16Q13 84 67 88M125 35H158Q161 84 107 88" stroke="#ff5335" stroke-width="12"/>
    <path d="M76 90H98V125H76Z" fill="#db3527"/>
    <path d="M40 21H134C133 64 127 104 87 108 47 104 41 65 40 21Z" fill="#ff5032"/>
    <path d="M38 20H136" stroke="#e03221" stroke-width="13"/>
    <path d="m87 37 8 16 18 3-13 13 3 18-16-9-16 9 3-18-13-13 18-3Z" fill="#fffaf1"/>
    <path d="M76 113H98L111 132H63Z" fill="#ff5032"/>
    <path d="M59 131H115L124 156H50Z" fill="#426087"/>
    <path d="M48 156H126" stroke="#213e60" stroke-width="8"/>
    <path d="M74 139H100V148H74Z" fill="#e0e9fb"/>
  </g>`);
}

export const drawings = {
  car0:dash(), car0Reverse:dash(true), car1:bolt(), car2:carve(), car3:rumble(),
  cup0:beach(), cup1:snow(), cup2:backyard(), cup3:canyon(), cup4:playroom(), trophy:trophy()
};
