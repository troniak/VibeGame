import type {ProfileReceipt} from '../../../shared/src/protocol';
declare global {interface Window {VibeProfile?:{ready:Promise<unknown>;token:string;rename(name:string):Promise<unknown>;claim(receipt:ProfileReceipt):void}}}
export {};
