import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDiscovery, validateDiscovery, RESEARCH_DISCOVERY, DIRECT_DISCOVERY, safeDiscoveryUrl } from '../functions/lib/source-discovery.js';
import { onRequestGet } from '../functions/api/news/discovery.js';
import { SOURCES, SOURCE_FINGERPRINT } from '../functions/api/news.js';
import { SOURCE_RESEARCH_CANDIDATES, ADMISSION_FINGERPRINT } from '../functions/lib/news-source-admission.js';

test('directory preserves canonical feed inventory and separates additional links',()=>{
  const result=buildDiscovery();
  assert.ok(result);
  assert.equal(result.counts.monitored,SOURCES.length);
  assert.equal(SOURCES.length,21);
  assert.equal(result.counts.research,SOURCE_RESEARCH_CANDIDATES.length);
  assert.equal(result.counts.linkOnly,DIRECT_DISCOVERY.length);
  assert.deepEqual(result.feedLanguages,['en','ja']);
  assert.equal(result.entries.filter(x=>x.status==='monitored'&&x.languages[0]==='en').length,20);
  assert.ok(result.entries.filter(x=>x.status==='link-only').every(x=>x.rights==='not-reviewed'));
  assert.ok(result.entries.filter(x=>x.status==='research').every(x=>x.health==='not-certified'));
  assert.equal(result.entries.find(x=>x.id==='al-jazeera-arabic').relatedSourceId,'al-jazeera');
  assert.equal(result.entries.filter(x=>x.id==='global-voices-original').length,1);
  assert.ok(result.entries.find(x=>x.id==='global-voices-original').languages.includes('sw'));
});
test('research discovery rejects missing metadata, duplicate ids, unreviewed candidates, unsafe links and invented related publishers',()=>{
  assert.equal(validateDiscovery().valid,true);
  assert.equal(validateDiscovery(RESEARCH_DISCOVERY.slice(1),DIRECT_DISCOVERY).valid,false);
  assert.equal(validateDiscovery(RESEARCH_DISCOVERY,[...DIRECT_DISCOVERY,DIRECT_DISCOVERY[0]]).valid,false);
  assert.equal(validateDiscovery(RESEARCH_DISCOVERY,DIRECT_DISCOVERY.map((x,i)=>i===0?{...x,url:'javascript:alert(1)'}:x)).valid,false);
  assert.equal(validateDiscovery(RESEARCH_DISCOVERY,DIRECT_DISCOVERY.map((x,i)=>i===0?{...x,relatedSourceId:'invented'}:x)).valid,false);
  assert.equal(validateDiscovery(RESEARCH_DISCOVERY,DIRECT_DISCOVERY,SOURCE_RESEARCH_CANDIDATES.map((x,i)=>i===0?{...x,disposition:'production'}:x)).valid,false);
  assert.equal(validateDiscovery(RESEARCH_DISCOVERY,DIRECT_DISCOVERY.map((x,i)=>i===0?{...x,reviewedAt:'2026-02-30'}:x)).valid,false);
  for(const url of ['http://example.org/','javascript:alert(1)','https://user:pass@example.org/','https://localhost/','https://127.0.0.1/','https://example.org:8080/']) assert.equal(safeDiscoveryUrl(url),false);
});
test('live authority is uncached and carries both canonical fingerprints',async()=>{
  const response=await onRequestGet();
  assert.equal(response.status,200);
  assert.match(response.headers.get('Cache-Control'),/no-store/);
  const data=await response.json();
  assert.equal(data.sourceFingerprint,SOURCE_FINGERPRINT);
  assert.equal(data.admissionFingerprint,ADMISSION_FINGERPRINT);
  assert.ok(Object.values(data.rules).every(value=>value===false));
});

test('GD-065 keeps the regional expansion outside ingestion and links to first-party evidence',()=>{
  const result=buildDiscovery();
  const batch=result.entries.filter(row=>row.status==='link-only' && row.reviewedAt==='2026-12-19');
  assert.equal(batch.length,20);
  for (const [region,count] of Object.entries({africa:4,americas:4,asia:8,pacific:4})) {
    assert.equal(batch.filter(entry=>entry.region===region).length,count);
  }
  for(const code of ['so','zu','ha','ta','si','ml','th','ms','tl','tpi']) {
    assert.ok(batch.some(entry=>entry.languages.includes(code)),code);
  }
  for(const row of batch) {
    assert.ok(row.evidenceUrls.includes(row.url));
    assert.equal(row.rights,'not-reviewed');
    assert.ok(!SOURCES.some(source=>source.url===row.url));
  }
});

test('GD-066 serves only original linked titles and supports immediate disablement',async()=>{
  const {headlines,onRequestGet:getZulu}=await import('../functions/api/news/isolezwe.js');
  const xml=(link,title='Title')=>'<item><title>'+title+'</title><link>'+link+
    '</link><description><![CDATA[<item><title>Hidden</title><link>https://isolezwe.co.za/fake</link></item>]]></description></item>';
  const href='https://isolezwe.co.za/story/';
  assert.deepEqual(headlines('<rss><channel>'+xml(href,'<![CDATA[One & Two]]>')+
    xml(href)+xml('https://example.com/other')+xml('https://user@isolezwe.co.za/id')+
    xml('javascript:alert(1)')+'</channel></rss>'),[{headline:'One & Two',href}]);
  assert.deepEqual(headlines('<!DOCTYPE rss><rss>'+xml(href)+'</rss>'),[]);
  const off=await getZulu({env:{ISOLEZWE_DISABLED:'1'}});
  assert.equal(off.status,503);
  assert.equal(off.headers.get('Cache-Control'),'no-store');
  assert.deepEqual((await off.json()).items,[]);
});

test('GD-066 exports only sampled subscription URLs at the publisher origin',()=>{
  const rows=buildDiscovery().entries.filter(x=>x.subscriptionUrl);
  assert.equal(rows.length,5);
  for(const row of rows) assert.equal(new URL(row.subscriptionUrl).origin,new URL(row.url).origin);
  const tampered=DIRECT_DISCOVERY.map(x=>x.id==='isolezwe'?{...x,subscriptionUrl:'https://example.com/rss/'}:x);
  assert.equal(validateDiscovery(RESEARCH_DISCOVERY,tampered).valid,false);
});

test('GD-073 language destinations are direct links with no ingestion or export',()=>{
  const rows = buildDiscovery().entries.filter(r=>r.reviewedAt==='2026-12-27' && r.status==='link-only');
  assert.deepEqual(rows.flatMap(r=>r.languages).sort(),['eu','kl','lg','mr','se','sm']);
  for (const row of rows) {
    assert.ok(row.evidenceUrls.includes(row.url));
    assert.equal(row.rights,'not-reviewed');
    assert.equal(row.subscriptionUrl,undefined);
    assert.ok(!SOURCES.some(source=>source.url===row.url));
  }
});
