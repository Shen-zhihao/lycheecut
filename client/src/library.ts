export interface PersonProfile {
  age_band: string; gender: string; identity: string; positioning: string; audience: string;
  timeline: string; relations: string; appellations: string[]; facts: string[]; redlines: string[]; extra: string;
}
export interface VoiceBinding {
  display_name?:string;
  library_voice_id?: string;
	source?: 'uploaded' | 'builtin' | 'cloned';
	references?: Partial<Record<'uploaded' | 'builtin' | 'cloned', VoiceReference>>;
	origin?: 'builtin' | 'cloned'; generation?: number;
	clean_asset_id?: string;
  platform: string; speaker_id: string; status: string; model_id: string; reference_asset_id: string; demo_asset_id: string;
  speed: number; tone_fidelity: boolean;
}
export interface VoiceReference { asset_id: string; source_asset_id?: string; demo_asset_id?: string; speaker_id?: string; model_id?: string; status: string; revision: number }
export interface ShotReference { shot: string; image_asset_id: string; video_asset_id: string }
export interface CharacterProfile {
  version: number; style: string; cognition: string; material: string; growth: string; manual: string;
  pending_facts: string[]; corpus_ids: string[]; source: string; created_at?: string;
}
export interface Studio {
  person: PersonProfile; style_instructions: string; visual_instructions: string; voice: VoiceBinding;
  shots: ShotReference[]; profile: CharacterProfile;
}
export interface CharacterRecord {
  training_summary?:string;training_revision?:number;reference_audios?:ReferenceAudio[];
  training_video_ids?:string[];
	shared_source_id?: string; shared_source_version?: number;
  active_avatar_candidate_id?:string;avatar_revision?:number;avatar_candidate_count?:number;avatar_candidates?:{id:string;revision:number;asset_id:string;created_at:string}[];
  id: string; schema_version: number; owner_user_id: string; name: string; tags: string[]; description: string;
  image_prompt: string; base_image_asset_id: string; default_look_id: string; voice_description: string;
  voice_asset_id: string; trait: string; status: string; version: number; studio: Studio;
  created_at?: string; updated_at?: string;
}
export interface LookRecord {
 training_summary?:string;training_revision?:number;trainings?:TrainingRecord[];
 shots?:ShotReference[];
  id: string; character_id: string; name: string; prompt: string; active_asset_id: string; status: string;
  version: number; current_revision: number; active_revision: number; active_candidate_id: string;
  candidates: { id: string; revision: number; asset_id: string; created_at: string }[];
}
export interface SceneRecord {root_asset_id?:string;parent_scene_id?:string;main_view_id?:string;selected_view_id?:string;views?:SceneRecord[]; id: string; name: string; tags: string[]; prompt: string; asset_id: string; status: string; version: number;candidates?:{id:string;revision:number;asset_id:string;created_at:string;source?:string}[] }
export interface ReferenceAudio {id:string;asset_id:string;source_asset_id?:string;name:string;start:number;end:number;duration:number}
export interface TrainingFrame {asset_id:string;seconds:number;text:string;emotion:string;shot?:string;prompt?:string}
export interface TrainingMotion {asset_id:string;source_asset_id:string;start:number;end:number;description:string;emotion:string;shot:string}
export interface TrainingSceneFrame {asset_id:string;seconds:number;name:string;prompt:string}
export interface TrainingRecord {scene_frames?:TrainingSceneFrame[];id:string;job_id:string;source_asset_id:string;source_duration:number;supersedes?:string;summary:string;character_observations:string;look_observations:string;primary_asset_id:string;primary_seconds:number;frames:TrainingFrame[];motions:TrainingMotion[];voices:ReferenceAudio[];uncertainties:string[]}
export function activeTrainings(records:TrainingRecord[]=[]){const replaced=new Set(records.map(v=>v.supersedes).filter(Boolean));return records.filter(v=>!replaced.has(v.id))}
export interface CorpusRecord {
	asr_job_id?: string;
  id: string; character_id: string; title: string; type: string; source_date: string; raw_text: string;
  cleaned_text: string; source_asset_id: string; version: number;
}
export interface ProfileVersion { id: string; character_id: string; profile: CharacterProfile }
export interface FrozenLibrary { character: CharacterRecord; look?: LookRecord; scene?: SceneRecord }
export const emptyProfile = (): CharacterProfile => ({version:0,style:'',cognition:'',material:'',growth:'',manual:'',pending_facts:[],corpus_ids:[],source:''});
export function emptyCharacter(): CharacterRecord {
  return {id:'',schema_version:1,owner_user_id:'',name:'',tags:[],description:'',image_prompt:'',base_image_asset_id:'',default_look_id:'',voice_description:'',voice_asset_id:'',trait:'',status:'draft',version:0,
    studio:{person:{age_band:'',gender:'',identity:'',positioning:'',audience:'',timeline:'',relations:'',appellations:[],facts:[],redlines:[],extra:''},style_instructions:'',visual_instructions:'',voice:{platform:'volcengine',speaker_id:'',status:'unbound',model_id:'',reference_asset_id:'',demo_asset_id:'',speed:.9,tone_fidelity:true},shots:[],profile:emptyProfile()}};
}
export const emptyLook = (character_id: string): LookRecord => ({id:'',character_id,name:'',prompt:'',active_asset_id:'',status:'draft',version:0,current_revision:0,active_revision:0,active_candidate_id:'',candidates:[]});
export const emptyScene = (): SceneRecord => ({id:'',name:'',tags:[],prompt:'',asset_id:'',status:'draft',version:0});
export const emptyCorpus = (character_id: string): CorpusRecord => ({id:'',character_id,title:'',type:'口播',source_date:'',raw_text:'',cleaned_text:'',source_asset_id:'',version:0});
