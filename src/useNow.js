import {useEffect,useState} from 'react';

// The current instant, refreshed on an interval, for screens that decide by the clock (a provisional hold disappears when its deadline passes,
// even before the next refresh of the data). The interval callback is the only place that sets the state.
export function useNow(intervalMs=15000){
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),intervalMs);return()=>clearInterval(timer);},[intervalMs]);
  return now;
}