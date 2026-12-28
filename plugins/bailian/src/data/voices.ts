import type { Voice } from "@phi-ai/athena-plugin-sdk/model-provider";
import type { Region } from "../vendor";

// No request lists the vendor's own voices, so they are written down here as its
// documentation has them (2026-12-24):
// https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list

type Gender = "female" | "male";
type Row = [id: string, name: string, gender?: Gender];

const FLASH = "qwen-audio-3.1-tts-flash";
const PLUS = "qwen-audio-3.1-tts-plus";

const FLAGSHIPS: Row[] = [
  ["longanlingxin_v3.1", "龙安灵心", "female"],
  ["longanhuan_v3.1", "龙安欢", "female"],
  ["longanfengyue_v3.1", "龙安风悦", "female"],
  ["xunanchuan_v3.1", "许南川", "male"],
];
/** Of the flagship voices, for the first model only. */
const MANY = ["zh", "en", "ja", "ko", "fr", "de", "pt", "it", "vi", "id"];

/** Mandarin only, but for the last. One is a child's, with no gender given. */
const MANDARIN: Row[] = [
  ["yuxiaoyun_v3.1", "于小云", "female"],
  ["qiaoxiaojiao_v3.1", "乔小娇", "female"],
  ["xiaxiaochen_v3.1", "夏小晨", "female"],
  ["anmingyuan_v3.1", "安明远", "male"],
  ["wenhuaiqing_v3.1", "温怀清", "female"],
  ["anxiaolan_v3.1", "安小岚", "female"],
  ["xieshurou_v3.1", "谢舒柔", "female"],
  ["baiqinglan_v3.1", "白清岚", "female"],
  ["xuyuyuan_v3.1", "许玉远", "female"],
  ["anruorou_v3.1", "安若柔", "female"],
  ["wenhuaizhi_v3.1", "闻怀之", "female"],
  ["xiaoxingzhi_v3.1", "萧行之", "female"],
  ["guyunshu_v3.1", "顾云舒", "female"],
  ["huozhuoshi_v3.1", "霍拙石", "male"],
  ["yeqinghe_v3.1", "叶清禾", "female"],
  ["yunhuanhuan_v3.1", "云欢欢", "female"],
  ["xuxiaoqiao_v3.1", "徐小俏", "female"],
  ["baianran_v3.1", "白安然", "female"],
  ["xuyanchu_v3.1", "许言初", "female"],
  ["yezhiqing_v3.1", "叶知晴", "female"],
  ["andi_v3.1", "安迪", "male"],
  ["anyuqing_v3.1", "安语晴", "female"],
  ["linxiaoling_v3.1", "林小灵", "female"],
  ["longfeifei_v3.1", "龙菲菲", "female"],
  ["longjing_v3.1", "龙婧", "female"],
  ["longqiang_v3.1", "龙嫱", "female"],
  ["longyan_v3.1", "龙颜", "female"],
  ["longxiaobai_v3.1", "龙小白", "female"],
  ["longyue_v3.1", "龙悦", "female"],
  ["longcheng_v3.1", "龙橙", "male"],
  ["longlaotie_v3.1", "龙老铁", "male"],
  ["longshao_v3.1", "龙邵", "male"],
  ["longshu_v3.1", "龙书", "male"],
  ["longze_v3.1", "龙泽", "male"],
  ["longhao_v3.1", "龙浩", "male"],
  ["longjin_v3.1", "龙津", "male"],
  ["longnan_v3.1", "龙楠", "male"],
  ["longshuo_v3.1", "龙硕", "male"],
  ["longtian_v3.1", "龙天", "male"],
  ["longxiaocheng_v3.1", "龙小诚", "male"],
  ["longke_v3.1", "龙可"],
  ["loongbella_v3.1", "Bella", "female"],
];
const BELLA = "loongbella_v3.1";

const ENGLISH: [...Required<Row>, accent: string][] = [
  ["Emily_v3.1", "Emily", "female", "en-GB"],
  ["Luna_v3.1", "Luna", "female", "en-GB"],
  ["Eric_v3.1", "Eric", "male", "en-GB"],
  ["Luca_v3.1", "Luca", "male", "en-GB"],
  ["Abby_v3.1", "Abby", "female", "en-US"],
  ["Annie_v3.1", "Annie", "female", "en-US"],
  ["Ava_v3.1", "Ava", "female", "en-US"],
  ["Beth_v3.1", "Beth", "female", "en-US"],
  ["Betty_v3.1", "Betty", "female", "en-US"],
  ["Cally_v3.1", "Cally", "female", "en-US"],
  ["Cindy_v3.1", "Cindy", "female", "en-US"],
  ["Donna_v3.1", "Donna", "female", "en-US"],
  ["Andy_v3.1", "Andy", "male", "en-US"],
  ["Brian_v3.1", "Brian", "male", "en-US"],
  ["David_v3.1", "David", "male", "en-US"],
];

/** Which languages these speak is not documented. */
const OTHERS: Row[] = [
  ["longanyuanfei_v3.1", "龙安元妃", "female"],
  ["longjielidou_v3.1", "龙杰力豆", "male"],
  ["longanlingxi_v3.1", "龙安灵希", "female"],
  ["longhuohuo_v3.1", "龙火火", "male"],
  ["longyingtao_v3.1", "龙应桃", "female"],
  ["longanya_v3.1", "龙安雅", "female"],
  ["longwan_v3.1", "龙婉", "female"],
  ["longxing_v3.1", "龙星", "female"],
  ["longhua_v3.1", "龙华", "female"],
  ["longhan_v3.1", "龙寒", "male"],
  ["longanzhi_v3.1", "龙安智", "male"],
  ["longzhe_v3.1", "龙哲", "male"],
  ["longanyang_v3.1", "龙安洋", "male"],
  ["libai_v3.1", "李白", "male"],
  ["longling_v3.1", "龙铃", "female"],
  ["longniuniu_v3.1", "龙牛牛", "male"],
  ["longshanshan_v3.1", "龙闪闪", "male"],
  ["longpaopao_v3.1", "龙泡泡", "female"],
  ["loongstella_v3.1", "loongstella", "female"],
  ["longyuan_v3.1", "龙媛", "female"],
  ["longmiao_v3.1", "龙妙", "female"],
  ["longsanshu_v3.1", "龙三叔", "male"],
  ["longanli_v3.1", "龙安莉", "female"],
  ["longanwen_v3.1", "龙安温", "female"],
  ["longanlang_v3.1", "龙安朗", "male"],
  ["longxiaoxia_v3.1", "龙小夏", "female"],
  ["longanchong_v3.1", "龙安冲", "male"],
];

/** One language each. The id is made of the name and the vendor's code. */
const NATIVES: [name: string, code: string, gender: Gender][] = [
  ["Zora", "bg", "male"],
  ["Linde", "nl", "male"],
  ["Hajnal", "hu", "female"],
  ["Senin", "ro", "male"],
  ["Birk", "da", "male"],
  ["Lipa", "hr", "male"],
  ["Avgi", "el", "male"],
  ["Jitrenka", "cs", "male"],
  ["Solglimt", "nn", "male"],
  ["Glimma", "sv", "female"],
  ["Svar", "hi", "male"],
  ["Iskra", "sk", "female"],
  ["Aava", "fi", "male"],
  ["Sahar", "ur", "male"],
  ["Jasna", "sr", "male"],
  ["Brisa", "es_mx", "female"],
  ["Ausra", "lt", "male"],
  ["Rasa", "lv", "female"],
  ["Deniz", "tr", "male"],
  ["Ava", "fa", "male"],
  ["Or", "he", "male"],
  ["Ayalguu", "mn", "male"],
  ["Zarja", "sl", "male"],
  ["Ishiq", "az", "male"],
  ["Zorza", "pl", "male"],
  ["Alba", "ca", "male"],
  ["Romduol", "km", "male"],
  ["Aurora", "pt_br", "male"],
  ["Dao", "lo", "male"],
  ["Tsiskari", "ka", "male"],
  ["Lente", "af", "female"],
  ["Kiran", "ne", "male"],
  ["Zorka", "be", "female"],
  ["Nilaav", "ml", "female"],
  ["Staer", "lb", "female"],
  ["Drita", "sq", "male"],
  ["Nila", "ta", "female"],
  ["Aruna", "si", "male"],
  ["Vennela", "te", "male"],
  ["Sade", "et", "female"],
  ["Bituon", "ceb", "male"],
  ["Vedrina", "bs", "female"],
  ["LaYaung", "my", "male"],
  ["Luys", "hy", "female"],
  ["Lumen", "la", "male"],
  ["Birta", "is", "male"],
  ["Zerniq", "mt", "female"],
  ["Nuru", "sw", "female"],
  ["Arai", "kk", "male"],
  ["Zetwal", "crs", "female"],
  ["Zoria", "uk", "male"],
  ["Nagi", "ja", "male"],
  ["Haneul", "ko", "male"],
  ["Aube", "fr", "female"],
  ["Lerche", "de", "female"],
  ["Veter", "ru", "male"],
  ["Rugiada", "it", "female"],
  ["Albor", "es", "male"],
  ["Farol", "pt", "male"],
  ["Naseem", "ar", "male"],
  ["Embun", "id", "male"],
  ["May", "vi", "male"],
  ["Bayu", "ms", "male"],
  ["Sailom", "th", "male"],
  ["Hiraya", "tl", "female"],
];
/** The codes that are not BCP 47 as they are. */
const CODES: Record<string, Pick<Voice, "languages" | "accent">> = {
  es_mx: { languages: ["es"], accent: "es-MX" },
  pt_br: { languages: ["pt"], accent: "pt-BR" },
  // The documentation calls it Norwegian, and Macs know that as Bokmål.
  nn: { languages: ["no", "nb", "nn"] },
  tl: { languages: ["fil"] },
};

const voice = ([id, name, gender]: Row, more: Pick<Voice, "languages" | "accent"> = {}): Voice => ({
  id,
  name,
  ...(gender && { gender }),
  ...more,
});

const everywhere: Voice[] = [
  ...FLAGSHIPS.map((row) => voice(row, { languages: MANY })),
  ...ENGLISH.map(([id, name, gender, accent]) =>
    voice([id, name, gender], { languages: ["en"], accent }),
  ),
  ...NATIVES.map(([name, code, gender]) =>
    voice(
      [`${FLASH}-${name.toLowerCase()}_${code}`, name, gender],
      CODES[code] ?? { languages: [code] },
    ),
  ),
];
const inBeijing: Voice[] = [
  ...MANDARIN.map((row) => voice(row, { languages: row[0] === BELLA ? ["zh", "en"] : ["zh"] })),
  ...OTHERS.map((row) => voice(row)),
];

/** The vendor's voices for a model. The first is the one used unasked. */
export function voicesOf(model: string, region: Region): readonly Voice[] {
  if (model === PLUS) return FLAGSHIPS.map((row) => voice(row));
  if (model !== FLASH) return [];
  return region === "cn-beijing" ? [...everywhere, ...inBeijing] : everywhere;
}
