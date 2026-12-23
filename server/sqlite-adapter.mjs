export function d1Adapter(database){return {
 prepare(sql){let statement=database.prepare(sql),args=[];return {
  bind(...values){args=values;return this;},
  first(){return statement.get(...args)||null;},
  all(){const results=statement.all(...args);return{results,success:true,meta:{changes:Number(database.prepare('SELECT changes() AS n').get().n)}};},
  run(){let r=statement.run(...args);return{success:true,meta:{changes:Number(r.changes)}};},
 };},
 batch(statements){database.exec('BEGIN');try{const results=statements.map(s=>s.all());database.exec('COMMIT');return results;}catch(e){database.exec('ROLLBACK');throw e;}},
};}
