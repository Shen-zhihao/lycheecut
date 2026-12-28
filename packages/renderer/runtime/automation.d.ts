export interface AutomationPoint {at:number;speed:number;gain:number}
export interface Automation {version:1;points:AutomationPoint[]}
export interface TimeMap {points:AutomationPoint[];sourceDuration:number;duration:number;at:(time:number)=>AutomationPoint;toOutput:(time:number)=>number;toSource:(time:number)=>number}
export const SPEED_MIN:number,SPEED_MAX:number,GAIN_MAX:number;
export function normalizeAutomation(value?:unknown):Automation;
export function automationValue(points:AutomationPoint[],sourceTime:number):AutomationPoint;
export function hasAutomation(value?:unknown):boolean;
export function createTimeMap(value:unknown,sourceDuration:number,fps?:number):TimeMap;
export function setAutomationPoint(value:unknown,at:number,patch:Partial<Pick<AutomationPoint,'speed'|'gain'>>):Automation;
export function removeAutomationPoint(value:unknown,at:number):Automation;
export function extendedSource(map:TimeMap,time:number):number;
export function extendedOutput(map:TimeMap,time:number):number;
