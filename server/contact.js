// KodeX contact shown where a client may want something customized. Overridable by env.
export function kodexContact(env=process.env){
  const phone=String(env.KODEX_CONTACT_PHONE||'(61) 9-8277-5972').trim();
  const digits=phone.replace(/\D/g,'');
  return {
    phone,
    whatsapp:`https://wa.me/${digits.length<=11?'55'+digits:digits}`,
    instagram:String(env.KODEX_INSTAGRAM||'https://www.instagram.com/kodexsoftwarehouse').trim()
  };
}
