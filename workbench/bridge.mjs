function backtest(api,series,initial,horizon){
  if(!Array.isArray(series)||!series.every(Number.isFinite)||
    !Number.isSafeInteger(initial)||initial<2||!Number.isSafeInteger(horizon)||horizon<1||
    initial+horizon>series.length)throw RangeError('Provide at least two training rows and a complete holdout')
  const n=Math.floor((series.length-initial)/horizon)
  if(n>10000||n*(2*initial+(n-1)*horizon)/2>50000000)
    throw RangeError('Increase the horizon to reduce the training budget')
  const y=Float64Array.from(series),x=Float64Array.from(series,(_,i)=>i)
  const folds=[]
  for(let start=initial;start+horizon<=series.length;start+=horizon){
    const end=start+horizon
    const {slope,intercept}=api.fit(x.subarray(0,start),y.subarray(0,start))
    const design=Float64Array.from({length:2*horizon},(_,i)=>i%2?1:start+i/2)
    const prediction=api.multiply(design,Float64Array.of(slope,intercept),horizon,2,1)
    const actual=y.subarray(start,end)
    const naive=new Float64Array(horizon).fill(y[start-1])
    folds.push({train:[0,start],test:[start,end],prediction:[...prediction],
      metrics:api.errors(actual,prediction),baseline:api.errors(actual,naive)})
  }
  return {folds,unusedTail:(series.length-initial)%horizon}
}

export function processData(api,{actual,predicted,baseline,weights,series,initial,horizon}){
  if(series!==undefined){
    if([actual,predicted,baseline,weights].some(x=>x!==undefined))
      throw TypeError('Use separate inputs for backtesting and scoring')
    return backtest(api,series,initial,horizon)
  }
  if(weights!==undefined&&(!Array.isArray(weights)||!weights.every(Number.isFinite)))
    throw TypeError('Expected finite weights')
  function score(series){
    if(!Array.isArray(actual)||!Array.isArray(series)||!actual.every(Number.isFinite)||!series.every(Number.isFinite))
      throw TypeError('Supply two arrays of finite numbers')
    const a=Float64Array.from(actual),b=Float64Array.from(series)
    return weights===undefined?api.errors(a,b):api.weightedErrors(a,b,Float64Array.from(weights))
  }
  const metrics=score(predicted)
  let worst=weights===undefined?0:weights.findIndex(w=>w>0)
  for(let i=1;i<actual.length;i++){
    if(weights!==undefined&&weights[i]===0)continue
    if(Math.abs(predicted[i]-actual[i])>Math.abs(predicted[worst]-actual[worst]))worst=i
  }
  const result={metrics,worst:{index:worst,residual:predicted[worst]-actual[worst]}}
  if(baseline!==undefined){
    result.baseline=score(baseline)
    result.rmseImprovement=result.baseline.rmse-metrics.rmse
  }
  return result
}
