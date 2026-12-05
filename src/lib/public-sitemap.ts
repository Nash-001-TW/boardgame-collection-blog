import {readPublicSitemapPaths} from './public-site-data';
const escape=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
const pageSize=20,maxPages=1000;
export async function publicSitemap(db:D1Database|undefined,origin:string,page?:number){
 const headers={'Content-Type':'application/xml; charset=utf-8','Cache-Control':'no-store'};
 try{
  if(page!==undefined&&(!Number.isSafeInteger(page)||page<1||page>maxPages))return new Response('Not found',{status:404,headers});
  const games=await readPublicSitemapPaths(db,pageSize*maxPages);
  if(page===undefined){const count=Math.max(1,Math.ceil(games.length/pageSize));return new Response('<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+Array.from({length:count},(_,i)=>'<sitemap><loc>'+escape(origin+'/sitemap/'+(i+1)+'.xml')+'</loc></sitemap>').join('')+'</sitemapindex>',{headers});}
  const pagePaths=games.slice((page-1)*pageSize,page*pageSize);
  if(page>1&&!pagePaths.length)return new Response('Not found',{status:404,headers});
  const paths=page===1?['/','/games','/collection','/blog','/about','/en/','/en/games','/en/collection','/en/blog','/en/about']:[];
  for(const path of pagePaths)paths.push(path,'/en'+path);
  return new Response('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+[...new Set(paths)].map(path=>'<url><loc>'+escape(origin+path)+'</loc></url>').join('')+'</urlset>',{headers});
 }catch(error){
  console.error('Public sitemap unavailable', error instanceof Error ? error.name : 'Unknown error');
  return new Response('Sitemap temporarily unavailable',{status:503,headers:{'Cache-Control':'no-store'}});}
}
