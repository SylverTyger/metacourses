// Closed set of numeric, programmatic figures. No AI-generated geometry or labels.
export function validateDiagram(d){
 if(!d||typeof d!=='object')return null;
 const int=(x,a,b)=>Number.isInteger(x)&&x>=a&&x<=b;
 switch(d.type){
 case 'ruler':return int(d.start,0,11)&&int(d.end,d.start+1,12)?{type:d.type,start:d.start,end:d.end}:null;
 case 'number_line':return int(d.min,-20,19)&&int(d.max,d.min+2,Math.min(20,d.min+12))&&int(d.value,d.min,d.max)?{type:d.type,min:d.min,max:d.max,value:d.value}:null;
 case 'fraction_grid':return int(d.denominator,2,12)&&int(d.numerator,0,d.denominator)?{type:d.type,numerator:d.numerator,denominator:d.denominator}:null;
 case 'powers_ten':return int(d.exponent,0,6)?{type:d.type,exponent:d.exponent}:null;
 case 'earth_moon':return {type:d.type};
 default:return null;
 }
}
export function fallbackDiagram(title){const s=String(title).toLowerCase();if(s.includes('ruler counts spaces'))return {type:'ruler',start:0,end:8};if(s.includes('powers of ten'))return {type:'powers_ten',exponent:3};if(s.includes('earth itself as a measuring stick')||s.includes('build and check the paper model'))return {type:'earth_moon'};if(s.includes('fractions, decimals'))return {type:'fraction_grid',numerator:3,denominator:4};if(s.includes('negative numbers and absolute value'))return {type:'number_line',min:-5,max:5,value:-3};return null;}
