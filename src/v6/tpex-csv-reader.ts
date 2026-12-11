export function parseCsv(text:string){
  const rows:string[][]=[];let row:string[]=[],cell="",quoted=false,closed=false;
  const field=()=>{row.push(cell);cell="";closed=false;};
  const line=()=>{field();rows.push(row);row=[];};
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}
      else cell+=c;
    }else if(c===","){field();}
    else if(c==="\r"||c==="\n"){if(c==="\r"&&text[i+1]==="\n")i++;line();}
    else if(c==='"'&&!cell&&!closed)quoted=true;
    else if(closed){if(c!==" "&&c!=="\t")throw Error("TPEX_STATUS_CSV");}
    else if(c==='"')throw Error("TPEX_STATUS_CSV");
    else cell+=c;
  }
  if(quoted)throw Error("TPEX_STATUS_CSV");
  if(cell||row.length||closed)line();
  return rows;
}
