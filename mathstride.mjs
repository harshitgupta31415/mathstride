// Typed-array adapter for the same Blood exports used by native callers.
export async function createMathstride(source = new URL('./mathstride.wasm', import.meta.url)) {
  if (source instanceof URL || typeof source === 'string') {
    const response = await fetch(source)
    if (!response.ok) throw Error('Failed to load Mathstride: ' + response.status)
    source = await response.arrayBuffer()
  }
  const wasm = await WebAssembly.instantiate(source)
  const e = (wasm.instance ?? wasm).exports
  e.__wasm_call_ctors?.()

  function positive(n) {
    if (!Number.isSafeInteger(n) || n < 1 || n > 0xffffffff) throw RangeError('Expected a positive uint32')
    return n
  }

  // All slices start on aligned boundaries. Copy results before releasing the block.
  function call(inputs, Type, capacity, run) {
    const aligned = n => Math.ceil(n / 16) * 16
    const size = inputs.reduce((n, a) => n + aligned(a.byteLength), aligned(capacity * Type.BYTES_PER_ELEMENT))
    if (size > 128 * 1024 * 1024) throw RangeError('Browser adapter limit is 128 MiB per call')
    const bytes = Math.max(16, size)
    const base = e.blood_alloc(bytes, 16)
    if (!base) throw RangeError('Insufficient WebAssembly memory')
    try {
      let ptr = base
      const args = []
      for (const input of inputs) {
        new Uint8Array(e.memory.buffer, ptr, input.byteLength).set(
          new Uint8Array(input.buffer, input.byteOffset, input.byteLength))
        args.push(ptr, input.length)
        ptr += aligned(input.byteLength)
      }
      const length = run(args, ptr, capacity)
      if (length < 0 || length > capacity) throw RangeError('Invalid mathstride input')
      return new Type(e.memory.buffer, ptr, length).slice()
    } finally {
      e.blood_free(base, bytes)
    }
  }

  function validate(a) {
    if (!(a instanceof Float64Array) || !a.length) throw TypeError('Expected nonempty Float64Array')
  }
  function checked(code, size) {
    if (code !== 1) throw RangeError(code === -2 ? 'Degenerate input or overflow' : 'Check dimensions and finite values')
    return size
  }
  function quantiles(values,probabilities) {
    validate(values); validate(probabilities)
    return call([values,probabilities],Float64Array,values.length+probabilities.length,
      (args,p,n)=>checked(e.mt_quantiles(...args,p,n),probabilities.length))
  }
  const moments=new WeakMap()
  function covariance(columns){
    positive(columns)
    if(columns>64)throw RangeError('At most 64 columns')
    const size=1+columns+columns*columns
    function absorb(right){
      const left=moments.get(model)
      const result=left?call([left,right],Float64Array,size,
        (a,p,n)=>checked(e.mt_cov_merge(...a,columns,p,n),n)):right
      moments.set(model,result)
      return model
    }
    const model=Object.freeze({
      columns,
      get count(){return moments.get(model)?.[0]??0},
      push(matrix){
        validate(matrix)
        if(matrix.length%columns||matrix.length>8000000||matrix.length*columns>100000000)
          throw RangeError('Invalid batch size')
        return absorb(call([matrix],Float64Array,size,
          (a,p,n)=>checked(e.mt_cov_batch(...a,columns,p,n),n)))
      },
      merge(other){
        if(!moments.has(other)||other===model||other.columns!==columns)
          throw TypeError('Expected another accumulator of the same width')
        const right=moments.get(other)
        return right?absorb(right):model
      },
      summary(ddof=1){
        const data=moments.get(model)
        if(!data||![0,1].includes(ddof)||data[0]<=ddof)throw RangeError('Check row count and ddof')
        const count=data[0],means=data.slice(1,1+columns)
        const matrix=data.slice(1+columns).map(x=>x/(count-ddof))
        const correlation=matrix.map((x,i)=>{
          const j=Math.floor(i/columns),k=i%columns
          const a=matrix[j*columns+j],b=matrix[k*columns+k]
          if(!a||!b)return NaN
          return j===k?1:Math.max(-1,Math.min(1,x/Math.sqrt(a)/Math.sqrt(b)))
        })
        return {count,means,covariance:matrix,correlation}
      }
    })
    moments.set(model,null)
    return model
  }
  return {
    covariance,quantiles,
    calibrate(readings,reference,train){
      validate(readings)
      validate(reference)
      const held=readings.length-train
      if(!Number.isInteger(train)||train<2||held<1||reference.length!==readings.length)
        throw RangeError('Expected paired readings, two training rows and a holdout')
      const raw=call([readings,reference],Float64Array,8+2*held,(args,p,size)=>
        checked(e.mt_calibrate(...args,train,p,size),size))
      const score=i=>({mae:raw[i],rmse:raw[i+1],bias:raw[i+2]})
      return {slope:raw[0],intercept:raw[1],baseline:score(2),calibrated:score(5),
        predicted:raw.slice(8,8+held),residuals:raw.slice(8+held)}
    },

    // Hold out each block until every prediction for that block has been made.
    backtest(x,y,{initial,block=1,window=initial}={}){
      validate(x);validate(y)
      if(x.length!==y.length||![initial,block,window].every(Number.isSafeInteger)||
        initial<2||initial>=x.length||block<1||window<2||window>initial)
        throw RangeError('Invalid backtest dimensions')
      if(Math.ceil((x.length-initial)/block)*window>50000000)
        throw RangeError('Reduce window or increase block')
      const predicted=new Float64Array(x.length-initial),folds=[]
      for(let i=initial;i<x.length;i+=block){
        const end=Math.min(i+block,x.length)
        const {slope,intercept}=this.fit(x.subarray(i-window,i),y.subarray(i-window,i))
        for(let j=i;j<end;j++)predicted[j-initial]=intercept+slope*x[j]
        folds.push({start:i,end,trainStart:i-window,slope,intercept,
          ...this.errors(y.subarray(i,end),predicted.subarray(i-initial,end-initial))})
      }
      return {folds,predicted,metrics:this.errors(y.subarray(initial),predicted)}
    },

    // Estimate a robust trend by repeatedly downweighting large residuals.
    robustFit(x,y,{delta=1.345,tolerance=1e-8,maxIterations=50}={}){
      validate(x);validate(y)
      if(!Number.isFinite(delta)||delta<=0||!Number.isFinite(tolerance)||tolerance<=0||
        !Number.isInteger(maxIterations)||maxIterations<1||maxIterations>1000||
        x.length!==y.length||x.length*maxIterations>50000000)throw RangeError('Invalid robust fit options')
      let model=this.fit(x,y)
      const residuals=new Float64Array(x.length),weights=new Float64Array(x.length)
      function refresh(){
        for(let i=0;i<x.length;i++)residuals[i]=y[i]-(model.slope*x[i]+model.intercept)
      }
      refresh()
      const scale=this.mad(residuals).mad*1.4826
      const threshold=delta*(scale||Number.EPSILON*Math.max(1,Math.abs(this.median(y))))
      if(!Number.isFinite(threshold)||threshold===0)throw RangeError('Invalid residual scale')
      for(let iteration=1;iteration<=maxIterations;iteration++){
        for(let i=0;i<weights.length;i++)weights[i]=Math.min(1,threshold/Math.abs(residuals[i]))
        const next=this.weightedFit(x,y,weights)
        const converged=['slope','intercept'].every(k=>Math.abs(next[k]-model[k])<=tolerance*(1+Math.abs(model[k])))
        model=next
        refresh()
        if(converged||iteration===maxIterations)return {...model,threshold,converged,iterations:iteration,residuals,weights}
      }
    },
    interpolate(x,y,probes,{outside='error'}={}){
      validate(x);validate(y)
      if(!(probes instanceof Float64Array)||!['error','clamp'].includes(outside))
        throw TypeError('Expected Float64Array probes and an error or clamp policy')
      return call([x,y,probes],Float64Array,probes.length,(a,p,n)=>
        checked(e.mt_interpolate(...a,Number(outside==='clamp'),p,n),n))
    },


    ridge(matrix,targets,columns,{penalty=1}={}){
      validate(matrix);validate(targets);positive(columns)
      const rows=targets.length,k=columns+1
      if(columns>63||matrix.length!==rows*columns||!Number.isFinite(penalty)||penalty<0||
         (rows+columns)*k*k>100000000||(rows+columns)*k>8000000)
        throw RangeError('Check ridge inputs and workspace limits')
      const api=this,scaler=api.fitScaler(matrix,columns)
      function design(values,padding=0){
        validate(values)
        if(values.length%columns||values.length/columns*k>8000000)throw RangeError('Incomplete or oversized matrix')
        const scaled=api.transform(values,scaler)
        const out=new Float64Array((scaled.length/columns+padding)*k)
        for(let i=0;i<scaled.length/columns;i++){
          out[i*k]=1
          out.set(scaled.subarray(i*columns,(i+1)*columns),i*k+1)
        }
        return out
      }
      const augmented=design(matrix,columns),rhs=new Float64Array(rows+columns)
      rhs.set(targets)
      for(let j=0;j<columns;j++)augmented[(rows+j)*k+1+j]=Math.sqrt(penalty)
      const beta=api.leastSquares(augmented,rhs,k)
      const coefficients=beta.slice(1)
      let intercept=beta[0]
      for(let j=0;j<columns;j++){
        coefficients[j]/=scaler.scales[j]
        intercept-=coefficients[j]*scaler.means[j]
      }
      if(!Number.isFinite(intercept)||!coefficients.every(Number.isFinite))throw RangeError('Coefficient overflow')
      function predict(values){
        const features=design(values)
        return api.multiply(features,beta,features.length/k,k,1)
      }
      return {intercept,coefficients,predict,penalty}
    },
    leastSquares(matrix,targets,columns,{tolerance=1e-12}={}){
      validate(matrix);validate(targets);positive(columns)
      if(columns>64||!Number.isFinite(tolerance))throw RangeError('Invalid model options')
      return call([matrix,targets],Float64Array,columns,(a,p,n)=>
        checked(e.mt_lstsq(...a,columns,tolerance,p,n),columns))
    },
    fitScaler(matrix,columns) {
      validate(matrix)
      positive(columns)
      if(matrix.length%columns)throw RangeError('Incomplete matrix row')
      const params=call([matrix],Float64Array,2*columns,
        (args,p,n)=>checked(e.mt_scaler(...args,columns,p,n),n))
      return {means:params.slice(0,columns),scales:params.slice(columns)}
    },
    transform(matrix,{means,scales},inverse=false) {
      validate(matrix); validate(means); validate(scales)
      if(typeof inverse!=='boolean'||means.length!==scales.length||matrix.length%means.length)
        throw RangeError('Invalid scaler shape or direction')
      if(means.length>4194304)throw RangeError('Scaler exceeds scratch budget')
      const params=new Float64Array(2*means.length)
      params.set(means);params.set(scales,means.length)
      return call([matrix,params],Float64Array,matrix.length,
        (args,p,n)=>checked(e.mt_transform(...args,Number(inverse),p,n),n))
    },
    median:values=>quantiles(values,Float64Array.of(.5))[0],
    mad(values){
      validate(values)
      const [median,mad]=call([values],Float64Array,values.length+3,(a,d,n)=>
        checked(e.mt_mad(...a,d+16,n-2,d,2),2))
      return {median,mad,zeroSpread:mad===0}
    },
    rolling(width){
      positive(width)
      if(width>1000000)throw RangeError('Width exceeds one million')
      const state=new Float64Array(8*width)
      return {
        reset(){state.fill(0)},
        push(values){
          if(!(values instanceof Float64Array))throw TypeError('Expected Float64Array')
          if(!values.length)return new Float64Array()
          // The mutable state lives in a temporary copy until the entire batch succeeds.
          return call([values,state],Float64Array,3*values.length,([x,n,s,k],d,len)=>{
            checked(e.mt_rolling(x,n,width,s,k,d,len),len)
            state.set(new Float64Array(e.memory.buffer,s,k))
            return len
          })
        }
      }
    },
    summary(a) {
      validate(a)
      const [sum,mean,variance,min,max] = call([a],Float64Array,5,(args,p,n)=>checked(e.mt_summary(...args,p,n),5))
      return {sum,mean,variance,min,max}
    },
    paired(x,y,ddof=0) {
      validate(x); validate(y)
      if (ddof!==0 && ddof!==1) throw RangeError('Use 0 for population or 1 for sample')
      let constant=false
      const [covariance,r]=call([x,y],Float64Array,2,(args,p,n)=>{
        const status=e.mt_paired(...args,ddof,p,n)
        constant=status===2
        return constant ? 2 : checked(status,2)
      })
      return {covariance,correlation:constant ? null : r}
    },
    weightedFit(x,y,weights) {
      validate(x); validate(y); validate(weights)
      const [slope,intercept]=call([x,y,weights],Float64Array,2,
        (args,p,n)=>checked(e.mt_weighted_fit(...args,p,n),2))
      return {slope,intercept}
    },
    weightedErrors(actual,predicted,weights) {
      validate(actual); validate(predicted); validate(weights)
      const [mae,rmse,bias]=call([actual,predicted,weights],Float64Array,3,
        (args,p,n)=>checked(e.mt_weighted_errors(...args,p,n),3))
      return {mae,rmse,bias}
    },
    errors(actual,predicted) {
      validate(actual); validate(predicted)
      const [mae,rmse,bias]=call([actual,predicted],Float64Array,3,
        (args,p,n)=>checked(e.mt_errors(...args,p,n),3))
      return {mae,rmse,bias}
    },
    fit(x,y) {
      validate(x); validate(y)
      const [slope,intercept] = call([x,y],Float64Array,2,(args,p,n)=>checked(e.mt_fit(...args,p,n),2))
      return {slope,intercept}
    },
    multiply(a,b,m,k,n) {
      validate(a); validate(b)
      positive(m); positive(k); positive(n)
      if (a.length!==m*k || b.length!==k*n) throw RangeError('Shape mismatch')
      return call([a,b],Float64Array,m*n,(args,p,size)=>checked(e.mt_multiply(...args,m,k,n,p,size),size))
    }
  }
}
