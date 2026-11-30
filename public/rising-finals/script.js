/* ============================================================
   CTVS Rising Finals bracket — Google Sheets powered broadcast graphic

   Sheet layout: four blocks of four columns, starting at column A:

     A-D Quarter-finals | E-H Semi-finals | I-L Third place | M-P Final
     Match name | Match ID | Players | Score

   A match takes two rows: the row holding its Match ID (upper player)
   and the row below it (lower player). A match name may be a merged cell
   covering several matches. Matches are placed by their order in each
   block, not by the text of the Match ID.
   ============================================================ */

const STORAGE_KEY = 'ctvs-bracket-config-rising';

const DEFAULT_CONFIG = {
  sheetId: '',
  sheetName: 'Sheet1',
  pillText: 'Rising Division',
  refreshSeconds: 15
};

/* One entry per sheet block, in column order; each position is the
   top-left corner of a match box on the 1920x1080 canvas. */
const STAGES = [
  [ {x:159,  y:278}, {x:159, y:480}, {x:159, y:681}, {x:159, y:883} ],  // quarter-finals
  [ {x:739,  y:379}, {x:739, y:782} ],                                  // semi-finals
  [ {x:1319, y:883} ],                                                  // third place
  [ {x:1319, y:586} ]                                                   // final
];
const BLOCK_WIDTH = 4;

function loadConfig(){
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if(!raw) return { ...DEFAULT_CONFIG };
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch(e){
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(cfg){
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch(e){}
}

/** Accepts either a raw Sheet ID or a full Google Sheets URL and returns the ID. */
function extractSheetId(input){
  if(!input) return '';
  const trimmed = input.trim();
  const match = trimmed.match(/\/d\/([a-zA-Z0-9-_]+)/);
  if(match) return match[1];
  return trimmed;
}

/* ---------------- CSV parsing (handles quoted fields) ---------------- */
function parseCSV(text){
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for(let i = 0; i < text.length; i++){
    const c = text[i];

    if(inQuotes){
      if(c === '"'){
        if(text[i + 1] === '"'){ field += '"'; i++; }
        else{ inQuotes = false; }
      } else {
        field += c;
      }
      continue;
    }

    if(c === '"'){ inQuotes = true; continue; }
    if(c === ','){ row.push(field); field = ''; continue; }
    if(c === '\r'){ continue; }
    if(c === '\n'){ row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += c;
  }
  if(field.length || row.length){ row.push(field); rows.push(row); }
  return rows;
}

/* ---------------- Bracket extraction ---------------- */
const cellText = (rows, r, c) => String(rows[r]?.[c] ?? '').trim();

/** Returns one array per stage, each holding that stage's matches in order. */
function extractBracket(rows){
  return STAGES.map((slots, stage) => {
    const col = stage * BLOCK_WIDTH;
    const matches = [];
    let title = '';
    for(let r = 0; r < rows.length && matches.length < slots.length; r++){
      // remember the latest match name (merged cells only fill their first row)
      title = cellText(rows, r, col) || title;
      if(!cellText(rows, r, col + 1)) continue;      // no Match ID on this row
      matches.push({
        title,
        id:      cellText(rows, r, col + 1),
        player1: cellText(rows, r, col + 2),
        player2: cellText(rows, r + 1, col + 2),
        score1:  cellText(rows, r, col + 3),
        score2:  cellText(rows, r + 1, col + 3)
      });
    }
    return matches;
  });
}

/* ---------------- Rendering ---------------- */
function escapeHTML(str){
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

/* "3rd" -> 3<sup>rd</sup> (as in the design). */
function formatText(text){
  return escapeHTML(text).replace(/(\d+)(st|nd|rd|th)\b/gi, '$1<sup class="ordinal">$2</sup>');
}

const formatScore = (a, b) => (a === '' || b === '') ? '-' : `${a} - ${b}`;

function playerHTML(name, side){
  const pending = /^(winner|loser)\b/i.test(name) ? ' player--pending' : '';
  return `<span class="player player--${side}${pending}"><span class="player-name">${formatText(name)}</span></span>`;
}

/** Shrink long titles / player names until they fit their space. */
function fitText(){
  document.querySelectorAll('.player, .match-header').forEach(box => {
    const text = box.firstElementChild;
    if(!text) return;
    text.style.fontSize = '';
    const style = getComputedStyle(box);
    const room = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    let size = parseFloat(getComputedStyle(text).fontSize);
    while(text.offsetWidth > room && size > 10){
      size -= 1;
      text.style.fontSize = size + 'px';
    }
  });
}

function renderBracket(bracket){
  const container = document.getElementById('bracket');
  container.innerHTML = '';

  STAGES.forEach((slots, stage) => {
    slots.forEach((pos, i) => {
      const m = bracket[stage]?.[i];
      const box = document.createElement('div');
      box.className = 'match-box ' + (m ? 'match-box--rising' : 'match-box--empty');
      box.setAttribute('role', 'listitem');
      box.style.left = pos.x + 'px';
      box.style.top = pos.y + 'px';
      box.innerHTML = m ? `
        <div class="match-header">
          <span class="match-title">${formatText(m.title)}</span>
        </div>
        <div class="match-body">
          ${playerHTML(m.player1, 'left')}
          <span class="score-pill">${escapeHTML(formatScore(m.score1, m.score2))}</span>
          ${playerHTML(m.player2, 'right')}
        </div>
      ` : `
        <div class="match-header"></div>
        <div class="match-body"></div>
      `;
      container.appendChild(box);
    });
  });
  fitText();
}

function setStatus(msg, isError){
  const el = document.getElementById('status');
  if(!msg){ el.hidden = true; return; }
  el.hidden = false;
  el.textContent = msg;
  el.classList.toggle('error', !!isError);
}

/* ---------------- Data fetch ---------------- */
async function fetchBracket(cfg){
  const id = extractSheetId(cfg.sheetId);
  if(!id){
    throw new Error('No Google Sheet configured yet. Click the gear icon to add one.');
  }
  // headers=0: stop Google from folding the top rows into column headers
  const url =
    `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&headers=0` +
    (cfg.sheetName ? `&sheet=${encodeURIComponent(cfg.sheetName)}` : '');

  const res = await fetch(url, { cache: 'no-store' });
  if(!res.ok){
    throw new Error(`Sheet request failed (${res.status}). Check sharing settings & tab name.`);
  }
  return extractBracket(parseCSV(await res.text()));
}

let refreshTimer = null;

/* On an error the last good bracket stays on screen. */
async function refresh(cfg){
  try{
    const bracket = await fetchBracket(cfg);
    const found = bracket.reduce((n, stage) => n + stage.length, 0);
    const total = STAGES.reduce((n, stage) => n + stage.length, 0);
    renderBracket(bracket);
    setStatus(found < total ? `Only ${found} of ${total} matches found — check the tab name and sheet layout.` : '', true);
  }catch(err){
    console.error(err);
    setStatus(err.message || 'Could not load the bracket.', true);
  }
}

function scheduleRefresh(cfg){
  if(refreshTimer) clearInterval(refreshTimer);
  const seconds = Math.max(3, Number(cfg.refreshSeconds) || DEFAULT_CONFIG.refreshSeconds);
  refreshTimer = setInterval(() => refresh(cfg), seconds * 1000);
}

/* ---------------- Fit 1920x1080 stage to the window ---------------- */
function fitStage(){
  const scale = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  document.getElementById('stage').style.setProperty('--scale', scale);
}

/* ---------------- Settings UI ---------------- */
/* Text of the pill in the top bar. */
function applyPillText(cfg){
  document.getElementById('division').textContent = cfg.pillText || DEFAULT_CONFIG.pillText;
}

function initSettingsUI(cfg){
  const btn   = document.getElementById('settingsBtn');
  const panel = document.getElementById('settingsPanel');
  const idIn  = document.getElementById('cfgSheetId');
  const nameIn= document.getElementById('cfgSheetName');
  const pillIn = document.getElementById('cfgPillText');
  const refreshIn = document.getElementById('cfgRefresh');

  idIn.value = cfg.sheetId;
  nameIn.value = cfg.sheetName;
  pillIn.value = cfg.pillText;
  refreshIn.value = cfg.refreshSeconds;

  const open = () => { panel.hidden = false; idIn.focus(); };
  const close = () => { panel.hidden = true; };

  btn.addEventListener('click', () => panel.hidden ? open() : close());
  document.getElementById('cfgClose').addEventListener('click', close);

  document.addEventListener('keydown', (e) => {
    if(e.key.toLowerCase() === 's' && document.activeElement.tagName !== 'INPUT'){
      panel.hidden ? open() : close();
    }
    if(e.key === 'Escape') close();
  });

  document.getElementById('cfgSave').addEventListener('click', () => {
    const newCfg = {
      sheetId: idIn.value.trim(),
      sheetName: nameIn.value.trim() || DEFAULT_CONFIG.sheetName,
      pillText: pillIn.value.trim() || DEFAULT_CONFIG.pillText,
      refreshSeconds: Number(refreshIn.value) || DEFAULT_CONFIG.refreshSeconds
    };
    saveConfig(newCfg);
    applyPillText(newCfg);
    close();
    refresh(newCfg);
    scheduleRefresh(newCfg);
  });

  // Auto-open on first run if nothing configured yet.
  if(!cfg.sheetId) open();
}

/* ---------------- Boot ---------------- */
(function init(){
  const cfg = loadConfig();
  fitStage();
  window.addEventListener('resize', fitStage);

  applyPillText(cfg);
  initSettingsUI(cfg);
  renderBracket([]);   // empty boxes until data arrives

  if(extractSheetId(cfg.sheetId)){
    setStatus('Loading bracket…', false);
    refresh(cfg);
    scheduleRefresh(cfg);
  } else {
    setStatus('No Google Sheet configured yet. Click the gear icon to add one.', true);
  }

  // Web fonts load only once text first uses them, which can be after the
  // text was measured. Fit again each time a font finishes loading.
  if(document.fonts){
    document.fonts.addEventListener('loadingdone', fitText);
    document.fonts.ready.then(fitText);
  }
})();
