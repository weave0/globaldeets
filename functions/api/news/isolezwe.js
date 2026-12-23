// GD-066. Noncommercial RSS headline display only (publisher terms 6, 27–29).
// Keep separate from translation, excerpt generation, offline copies and exports.
const endpoint = 'https://isolezwe.co.za/rss/';
const notice = '© Independent Online. All rights reserved.';
const cap = 512 * 1024;

function plain(value) {
  return value.trim().replace(/&(#x[a-f0-9]+|#\d+|amp|quot|apos|lt|gt|nbsp);/gi, (entity, code) => {
    if (!code.startsWith('#')) return ({amp:'&',quot:'"',apos:"'",lt:'<',gt:'>',nbsp:' '})[code] || entity;
    const point = code[1] === 'x' ? parseInt(code.slice(2),16) : Number(code.slice(1));
    return point > 31 && point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  });
}

export function headlines(xml) {
  if (xml.includes('\0') || /<!DOCTYPE|<!ENTITY/i.test(xml)) return [];
  // Remove comments and protect CDATA before looking for element boundaries.
  const blocks = [];
  const safe = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text) => {
    if (text == null) return '';
    blocks.push(text);
    return '\0' + (blocks.length - 1) + '\0';
  });
  if (!/<rss\b/i.test(safe) || !/<\/rss>\s*$/i.test(safe) || /<!\[CDATA|<!--/.test(safe)) return [];
  const read = value => plain(value.replace(/\0(\d+)\0/g, (_, i) => blocks[i]));
  const seen = new Set();
  const results = [];
  for (const [,item] of safe.split(/<item(?:\s[^>]*)?>/i).slice(1,31).map(part => part.match(/^([\s\S]*?)<\/item>/i) || [])) {
    if (!item) continue;
    const titles = [...item.matchAll(/<title>\s*([^<]*)<\/title>/gi)];
    const links = [...item.matchAll(/<link>\s*([^<]*)<\/link>/gi)];
    if (titles.length !== 1 || links.length !== 1) continue;
    const headline = read(titles[0][1]);
    if (!headline || headline.length > 500 || /[<>]/.test(headline)) continue;
    try {
      const url = new URL(read(links[0][1]));
      if (url.origin !== 'https://isolezwe.co.za' || url.username || url.password ||
          url.pathname === '/' || url.href.length > 2048 || seen.has(url.href)) continue;
      seen.add(url.href);
      results.push({headline,href:url.href});
      if (results.length === 10) break;
    } catch { /* Ignore invalid publisher links. */ }
  }
  return results;
}

export async function onRequestGet({env}) {
  const respond = (status, items = []) => new Response(JSON.stringify({notice,items}), {
    status, headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'},
  });
  if (env?.ISOLEZWE_DISABLED === '1') return respond(503);
  try {
    const response = await fetch(endpoint, {
      redirect:'manual', signal:AbortSignal.timeout(9000),
      headers:{Accept:'application/rss+xml, application/xml, text/xml','User-Agent':'GlobalDeets/1.0 (+https://globaldeets.com/about)'},
    });
    if (response.status !== 200 || !response.body) return respond(502);
    const reader = response.body.getReader();
    const decoder = new globalThis.TextDecoder('utf-8',{fatal:true});
    let size=0, xml='';
    try {
      while (true) {
        const {done,value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > cap) return respond(502);
        xml += decoder.decode(value,{stream:true});
      }
    } finally { await reader.cancel().catch(()=>{}); }
    const items=headlines(xml + decoder.decode());
    return items.length ? respond(200,items) : respond(502);
  } catch { return respond(502); }
}
