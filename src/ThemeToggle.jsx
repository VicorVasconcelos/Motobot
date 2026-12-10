import React,{useSyncExternalStore} from 'react';
import {Moon,Sun} from 'lucide-react';
import {getTheme,subscribeTheme,toggleTheme} from './theme';

// The only theme control: sun while dark (turn the light on), moon while light (turn it off).
export default function ThemeToggle(){
  const theme=useSyncExternalStore(subscribeTheme,getTheme,()=>'dark');
  const dark=theme==='dark',label=dark?'Acender a luz (tema claro)':'Apagar a luz (tema escuro)';
  return <button type="button" className="icon-button theme-toggle" data-theme-toggle onClick={toggleTheme} aria-label={label} title={label}>{dark?<Sun size={18}/>:<Moon size={18}/>}</button>;
}
