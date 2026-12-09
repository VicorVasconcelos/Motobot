// Dark is the default. The choice is kept in this browser and applies to the whole application.
const KEY='motobot-theme';
const COLORS={dark:'#1E2226',light:'#F3F5F7'};

export function getTheme(){
  try{return localStorage.getItem(KEY)==='light'?'light':'dark';}catch{return 'dark';}
}

export function setTheme(theme){
  const next=theme==='light'?'light':'dark';
  try{localStorage.setItem(KEY,next);}catch{/* private mode: the theme still applies to this page */}
  document.documentElement.setAttribute('data-theme',next);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',COLORS[next]);
  window.dispatchEvent(new Event('motobot-theme'));
  return next;
}

export const toggleTheme=()=>setTheme(getTheme()==='light'?'dark':'light');
export const initTheme=()=>setTheme(getTheme());
