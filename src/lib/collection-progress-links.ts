import type { ProgressAction } from './collection-progress';

export function collectionProgressHref(id: string, scope: string, lang: string, {kind,copyId}: ProgressAction) {
 const tab = (name: string, extra: Record<string,string> = {}) =>
 '/admin/collection/'+id+'/'+name+'?'+new URLSearchParams({scope,lang,...extra});
 switch(kind) {
  case 'arrival': return '/admin/purchases/arrival?'+new URLSearchParams({collection:id,lang});
  case 'copy': return tab('copies',{add:'1'})+'#add-copy';
  case 'seal': return tab('copies',{after:String(copyId!-1)})+'#copy-'+copyId;
  case 'purchase': return '/admin/purchases/entry?'+new URLSearchParams({collection:id,lang});
  case 'component': return tab('components');
  case 'count': return tab('components',{copy:String(copyId)});
  case 'sleeve': return tab('sleeves');
 }
}
