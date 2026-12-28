import {createMathstride} from '../mathstride.mjs'
import {processData} from './bridge.mjs'
async function load(url){
  const response=await fetch(url)
  if(!response.ok)throw Error('Cannot load the library')
  return response.arrayBuffer()
}

export async function execute(input,read=load){
  const bytes=await read(new URL('../mathstride.wasm',import.meta.url))
  const api=await createMathstride(bytes)
  const fields=input.series.trim().split(/,|\r?\n/)
  if(fields.some(s=>!s.trim()||!Number.isFinite(Number(s)))||fields.length>50000)throw Error('Use 1–50,000 numbers without blank entries.')
  const report=processData(api,{series:fields.map(Number),initial:input.initial,horizon:input.horizon})
  const rows=report.folds.map(({test,metrics,baseline})=>({first:test[0],last:test[1]-1,
    rmse:+metrics.rmse.toPrecision(6),baseline:+baseline.rmse.toPrecision(6),mae:+metrics.mae.toPrecision(6),bias:+metrics.bias.toPrecision(6)}))
  const wins=report.folds.filter(x=>x.metrics.rmse<x.baseline.rmse).length
  const rmses=Float64Array.from(report.folds,x=>x.metrics.rmse)
  const p95=api.quantiles(rmses,Float64Array.of(.95))[0]
  return {stats:{Folds:rows.length,'Lower RMSE':wins,'P95 RMSE':+p95.toPrecision(5)},rows,report,
    message:'Lower RMSE counts folds beating the baseline. Row numbers start at zero. Unused observations: '+report.unusedTail+'.'}
}
