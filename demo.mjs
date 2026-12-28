import {createMathstride} from './mathstride.mjs'
const get=id=>document.getElementById(id)
const input=get('input'), preview=get('preview'), status=get('status')
const initial=input.value
const predictor=get('predictor'), divisor=get('divisor')
function parse(text) {
  const fields=text.split(',')
  if(fields.some(v=>!v.trim()||!Number.isFinite(Number(v))))throw Error('Enter finite numbers separated by commas.')
  return Float64Array.from(fields,Number)
}
let lib
function render(){
  preview.replaceChildren()
  try{
    const y=parse(input.value)
    const x=predictor.value.trim()?parse(predictor.value):Float64Array.from(y,(_,i)=>i)
    if(x.length!==y.length)throw Error('Use the same number of x and y values.')
    const ddof=Number(divisor.value)
    if(ddof && y.length<2)throw Error('Sample covariance requires at least two pairs.')
    const [median,p95,p99]=lib.quantiles(y,Float64Array.of(.5,.95,.99))
    const stats={...lib.summary(y),median,p95,p99}
    const pair=lib.paired(x,y,ddof)
    const flat=x.every(v=>v===x[0])
    const line=flat?{}:lib.fit(x,y)
    status.textContent=y.length+' pairs · population variance · '+(ddof?'sample':'population')+' covariance'+
      (flat?' · A constant x cannot define a fitted line.':'')
    preview.textContent=Object.entries({...stats,...pair,...line}).map(([k,v])=>
      k+'   '+(v===null?'undefined (constant series)':Number(v.toPrecision(10)))).join('\n')
  }catch(error){status.textContent=error.message}
}
try {
  lib=await createMathstride()
  get('run').disabled=false
  get('run').onclick=()=>render(true)
  get('reset').onclick=()=>{input.value=initial;predictor.value='';divisor.value='0';render()}
  let timer
  divisor.onchange=render
  predictor.oninput=input.oninput=()=>{clearTimeout(timer);timer=setTimeout(()=>render(),240)}
  render()
}catch{status.textContent='The module could not load. Serve the web folder over HTTP and reload.'}
