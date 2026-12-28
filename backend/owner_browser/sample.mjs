// Only an inert synthetic storefront may be rendered. No external destination,
// user-provided HTML, customer identifier, saved memory or price reaches it.
const ok=v=>{if(!v)throw Error('Unverified catalog')};
function allowed(s){
  ok(s && Number.isInteger(s.menuItems) && s.menuItems>=1 && s.menuItems<=60);
  ok(['pickup','delivery'].includes(s.fulfillment) && ['hosted','counter'].includes(s.checkout));
  ok(['none','existing'].includes(s.booking) && typeof s.delivery==='boolean');
}
export async function readSample(page,sample){
  allowed(sample);
  const {menuItems,fulfillment,checkout,booking,delivery}=sample;
  const cards=Array.from({length:menuItems},(_,i)=>'<li>Item '+(i+1)+'</li>').join('');
  const html='<!doctype html><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;;form-action &#39;none&#39;;base-uri &#39;none&#39;"><title>Sample café</title>'+
    '<main><h1>Sample café</h1><details><summary>Menu and service options</summary>'+
    '<ul>'+cards+'</ul><dl><dt>Orders</dt><dd>'+fulfillment+'</dd><dt>Checkout</dt><dd>'+checkout+
    '</dd><dt>Booking</dt><dd>'+booking+'</dd><dt>Delivery</dt><dd>'+(delivery?'yes':'no')+'</dd></dl></details></main>';
  const url='data:text/html;charset=utf-8,'+encodeURIComponent(html);
  await page.goto(url,{waitUntil:'domcontentloaded',timeoutMs:10000});
  ok(await page.evaluate(()=>location.protocol==='data:' && document.title==='Sample café' &&
    !document.querySelector('details').open && !document.querySelector('form,a,script,img,iframe')));
  await page.locator('main > details > summary').click({timeoutMs:4000});
  const facts=await page.evaluate(()=>{
    const d=document.querySelector('main > details[open]');
    if(!d || performance.getEntriesByType('resource').length!==0)return null;
    const values=[...d.querySelectorAll('dd')].map(e=>e.innerText);
    if(values.length!==4 || !['yes','no'].includes(values[3]))return null;
    return {menuItems:d.querySelectorAll('li').length,fulfillment:values[0],
      checkout:values[1],booking:values[2],delivery:values[3]==='yes'};
  });
  allowed(facts);
  ok(facts.menuItems===menuItems&&facts.fulfillment===fulfillment&&facts.checkout===checkout&&facts.booking===booking&&facts.delivery===delivery);
  return facts;
}
