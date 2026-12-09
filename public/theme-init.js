// Applies the saved theme before the first paint, so a light-theme user never sees a dark flash.
(function(){
  var theme='dark';
  try{if(localStorage.getItem('motobot-theme')==='light')theme='light';}catch(e){}
  document.documentElement.setAttribute('data-theme',theme);
  var meta=document.querySelector('meta[name="theme-color"]');
  if(meta)meta.setAttribute('content',theme==='light'?'#F3F5F7':'#1E2226');
})();
