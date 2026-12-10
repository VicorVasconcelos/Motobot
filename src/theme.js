// Dark is the default. The choice is kept in this browser and applies to the whole application.
const KEY='motobot-theme';
const COLORS={dark:'#1E2226',light:'#F3F5F7'};

function stored(){
  try{return localStorage.getItem(KEY)==='light'?'light':'dark';}catch{return 'dark';}
}

// The attribute on <html> is the source of truth (public/theme-init.js sets it before the first paint),
// so the toggle keeps working when localStorage is blocked. Storage is only the fallback.
export function getTheme(){
  const current=typeof document==='undefined'?undefined:document.documentElement.dataset.theme;
  return current==='light'||current==='dark'?current:stored();
}

function applyTheme(next){
  document.documentElement.setAttribute('data-theme',next);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',COLORS[next]);
  window.dispatchEvent(new Event('motobot-theme'));
  return next;
}

export function setTheme(theme){
  const next=theme==='light'?'light':'dark';
  try{localStorage.setItem(KEY,next);}catch{/* private mode: the theme still applies to this page */}
  return applyTheme(next);
}

export const toggleTheme=()=>setTheme(getTheme()==='light'?'dark':'light');
export const initTheme=()=>setTheme(getTheme());

// For useSyncExternalStore: re-renders on a change made here or in another tab (the "storage" event).
export function subscribeTheme(callback){
  const onStorage=event=>{if(event.key===null||event.key===KEY){const next=stored();if(next!==getTheme())applyTheme(next);}};
  window.addEventListener('motobot-theme',callback);
  window.addEventListener('storage',onStorage);
  return()=>{window.removeEventListener('motobot-theme',callback);window.removeEventListener('storage',onStorage);};
}
