import type {
  CourseClass,
  CourseNature,
  CourseNatureSource,
  CoursePoolType,
} from './types.js';

export interface NatureClassificationInput {
  classType: CoursePoolType;
  courseTypeName?: string;
  courseTypeCode?: string;
  courseNatureName?: string;
  courseNatureCode?: string;
  publicCourseTypeName?: string;
  publicCourseTypeCode?: string;
  courseNumber?: string;
  courseName?: string;
  departmentName?: string;
  sportName?: string;
  isCompulsory?: boolean;
  isPublicElective?: boolean;
  fromJwxt?: boolean;
}

export interface NatureClassificationResult {
  nature: CourseNature;
  source: CourseNatureSource;
  displayLabel?: string;
}

/**
 * 西交教务系统 (jwxt) / 选课系统 (xkfw) 已知通识选修类别代码映射
 */
export const XJTU_ELECTIVE_CATEGORY_MAP: Record<string, { label: string; nature: CourseNature }> = {
  '06': { label: '基础通识类选修课', nature: 'general_elective' },
  '07': { label: '基础通识类核心课', nature: 'general_core' },
  '08': { label: '钱学森学院特色课', nature: 'general_elective' },
};

const GENERIC_POOL_LABELS = new Set([
  '',
  'TJKC',
  'FANKC',
  'FAWKC',
  'XGXK',
  'TYKC',
  'MANUAL',
  '主修推荐',
  '方案内',
  '方案内课程',
  '方案内跨选',
  '方案外',
  '方案外课程',
  '方案外跨选',
  '基础通识',
  '基础通识类',
  '校公选课',
  '体育专项',
  '已预置/已选课程',
  '自定义课程',
  '自定义规划课程',
]);

const PE_COURSE_NUMBER_REGEX = /^(?:PHED|PE|TY|SPOR)\d/i;
const PE_DEPARTMENT_REGEX = /体育(?:中心|学院|部|系|教学)/;
const PE_TIER_TOKEN_SOURCE = String.raw`(?:IV|VI|I{1,3}|V|[ⅠⅡⅢⅣⅤⅥ]|[1-6](?!\d)|[（(](?:[一二三四五六ⅠⅡⅢⅣⅤⅥ]|[1-6]|IV|VI|I{1,3}|V)[）)])`;
const PE_PREFIX_REGEX = new RegExp(
  `^(?:大学|公共)?体育(?:\\s*[-—–_·]?\\s*${PE_TIER_TOKEN_SOURCE})?`,
  'i',
);
const PE_REQUIRED_NAME_REGEX = new RegExp(
  `^(?:大学|公共)?体育(?:\\s*[-—–_·]?\\s*${PE_TIER_TOKEN_SOURCE})?(?:[\\s\\-—–_（(]|$)`,
  'i',
);
const PE_STRONG_NAME_REGEX = new RegExp(
  `(?:大学体育|公共体育|体育专项|体育选项|体育分项|体育俱乐部|体育拓展|体育提高|保健体育|体育保健|体质健康|体适能|体育\\s*[-—–_·]?\\s*${PE_TIER_TOKEN_SOURCE})`,
  'i',
);

/** 西交本科培养方案标准体育1~4课程号映射 */
const XJTU_PE_NUMBER_TIER_MAP: Record<string, number> = {
  PHED109050: 1,
  PHED109150: 2,
  PHED109250: 3,
  PHED109350: 4,
};

const TIER_TOKEN_MAP: Record<string, number> = {
  '1': 1,
  '2': 2,
  '3': 3,
  '4': 4,
  '5': 5,
  '6': 6,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  Ⅰ: 1,
  Ⅱ: 2,
  Ⅲ: 3,
  Ⅳ: 4,
  Ⅴ: 5,
  Ⅵ: 6,
  I: 1,
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
};

/**
 * 提取体育课对应的学期序号（体育1/体育2/体育3/体育4 -> 1..4，非分学期体育如目标课程/俱乐部返回 null）。
 */
export function extractPeTier(courseNumber?: string, courseName?: string): number | null {
  const cno = normalizeText(courseNumber).toUpperCase();
  if (cno && XJTU_PE_NUMBER_TIER_MAP[cno]) {
    return XJTU_PE_NUMBER_TIER_MAP[cno];
  }

  const name = normalizeText(courseName);
  if (name) {
    const m = name.match(
      /(?:大学|公共)?体育\s*[-—–_·]?\s*[（(]?\s*(IV|VI|III|II|I|V|[ⅠⅡⅢⅣⅤⅥ]|[1-6](?!\d)|[一二三四五六])\s*[）)]?(?=$|[\s\-—–_·:：/（(\[【])/i,
    );
    if (m?.[1]) {
      const hit = TIER_TOKEN_MAP[m[1].toUpperCase()];
      if (hit) return hit;
    }
  }

  const numMatch = cno.match(/^(?:PHED|PE)100([1-4])$/i);
  if (numMatch?.[1]) {
    return Number(numMatch[1]);
  }

  return null;
}
const PE_GENERAL_THEORY_NAME_REGEX =
  /(?:体育文化|体育欣赏|体育赏析|奥林匹克|运动营养|运动心理学|体育史|体育法|体育产业|体育经济|体育管理|体育新闻)/;
const PE_SPORT_KEYWORD_REGEX =
  /(?:篮球|足球|排球|羽毛球|乒乓球|网球|游泳|健美操|武术|太极拳?|瑜伽|跆拳道|击剑|射箭|赛艇|跑酷|定向越野|健美|啦啦操|体育舞蹈|交谊舞|拉丁舞|街舞|健身气功|壁球|棒垒球|棒球|垒球|橄榄球|攀岩|滑冰|轮滑|散打|搏击|拳击|舞龙舞狮|龙舟|匹克球|飞盘|普拉提|形体|体能|田径|中长跑|越野跑|轮滑|滑板|射艺|柔道|空手道|木兰拳|八段锦|跳绳|花样跳绳|毽球|板球|曲棍球|冰壶|旱地冰球|高尔夫|台球|斯诺克|气排球|手球|水球|冬泳|防身术|女子防身|男子健美|女子塑形|保健)/;

const NON_SPORT_TOKEN_REGEX =
  /^(?:[A-Za-z]{0,6}\d+[A-Za-z0-9]*|第?\d+班?|[一二三四五六七八九十]+|[ⅠⅡⅢⅣⅤⅥ]+|I{1,3}|IV|V|VI|全校|通识|必修|选修|公选|重修|辅修|理论|实验|实践|上|下|中|春|秋|兴庆|雁塔|曲江|苏州|创新港)$/i;

function normalizeText(s?: string): string {
  return (s || '').trim();
}

function isMeaningfulLabel(s: string): boolean {
  return Boolean(s) && !GENERIC_POOL_LABELS.has(s);
}

/**
 * 清洗候选体育专项名称，过滤课序号/班号/纯数字/学期罗马数字等噪声。
 */
export function cleanSportNameCandidate(raw?: string): string {
  const trimmed = normalizeText(raw)
    .replace(/^(?:体育项目|专项名称|项目名称|专项|项目)\s*[:：]\s*/, '')
    .replace(/^\s*[-—–_·:：/]+\s*/, '')
    .replace(/\s*[-—–_·:：/]+\s*$/, '')
    .replace(/(?:教学班|班级|班)?\s*[-—–_]?\s*\d{1,3}\s*班?$/, '')
    .trim();

  if (!trimmed || trimmed.length > 24) return '';
  if (NON_SPORT_TOKEN_REGEX.test(trimmed)) return '';
  if (/^(?:大学|公共)?体育(?:[ⅠⅡⅢⅣI1-6（）()一二三四]+)?$/i.test(trimmed)) return '';
  return trimmed;
}

/**
 * 从课程名 / 教学班名 / 备注中尝试提取体育专项名称（如 "体育-4-羽毛球" / "大学体育IV(羽毛球)" / "大学体育IV-游泳01" / "项目：网球"）。
 * 严防把 "体育-1" / "体育-2" / "体育-3" / "体育-4" 中的序号误当成专项名。
 */
export function extractSportNameFromText(
  courseName?: string,
  teachingClassName?: string,
  remark?: string,
): string {
  const candidates = [courseName, teachingClassName].map(normalizeText).filter(Boolean);

  for (const text of candidates) {
    // 1) 优先剥离完整的 "体育-1 / 体育-4 / 大学体育IV / 体育(四)" 前缀，再分析剩余部分
    const pePrefixMatch = text.match(PE_PREFIX_REGEX);
    if (pePrefixMatch && pePrefixMatch[0].length < text.length) {
      const remainder = text.slice(pePrefixMatch[0].length).trim();
      const sepRest = remainder.match(/^[-—–_·:：/]\s*(.+)$/);
      if (sepRest?.[1]) {
        const cleaned = cleanSportNameCandidate(sepRest[1]);
        if (cleaned) return cleaned;
      }
      const remBrackets = Array.from(remainder.matchAll(/[（(\[【]([^()（）\[\]【】]+)[)）\]】]/g));
      for (let i = remBrackets.length - 1; i >= 0; i--) {
        const cleaned = cleanSportNameCandidate(remBrackets[i][1]);
        if (cleaned && (PE_SPORT_KEYWORD_REGEX.test(cleaned) || !/^[男女]$/.test(cleaned))) {
          return cleaned;
        }
      }
    }

    // 1b) 若教学班名以课程名+分隔符开头（如 courseName="体育拓展", JXBMC="体育拓展-攀岩01"）
    const baseCourse = normalizeText(courseName);
    if (baseCourse && text !== baseCourse && text.startsWith(baseCourse)) {
      const remainder = text.slice(baseCourse.length).replace(/^\s*[-—–_·:：/]\s*/, '');
      const cleaned = cleanSportNameCandidate(remainder);
      if (cleaned) return cleaned;
    }

    // 2) 通用括号提取（如 "保健体育(太极拳)" / "大学体育IV（网球）"）
    const bracketMatches = Array.from(text.matchAll(/[（(\[【]([^()（）\[\]【】]+)[)）\]】]/g));
    for (let i = bracketMatches.length - 1; i >= 0; i--) {
      const cleaned = cleanSportNameCandidate(bracketMatches[i][1]);
      if (cleaned && (PE_SPORT_KEYWORD_REGEX.test(cleaned) || !/^[男女]$/.test(cleaned))) {
        return cleaned;
      }
    }

    // 3) 若教学班名本身直接是体育项目（如 "羽毛球(男)01" / "游泳"），不含 "体育" 课程名前缀
    if (
      text === normalizeText(teachingClassName) &&
      !/^(?:大学|公共)?体育/.test(text) &&
      PE_SPORT_KEYWORD_REGEX.test(text)
    ) {
      const cleaned = cleanSportNameCandidate(text);
      if (cleaned) return cleaned;
    }
  }

  // 4) 备注中的显式标注，如 "体育项目：羽毛球" / "专项:网球"
  const remarkText = normalizeText(remark);
  if (remarkText) {
    const m = remarkText.match(/(?:体育项目|运动项目|专项名称|体育专项|专项)\s*[:：]\s*([^,，;；。\s/|]+)/);
    if (m?.[1]) {
      const cleaned = cleanSportNameCandidate(m[1]);
      if (cleaned) return cleaned;
    }
  }

  return '';
}

/**
 * 去除体育课程名末尾的专项后缀，返回干净的基础课程名（同时完整保留 "体育-1" / "体育-2" / "体育-3" / "体育-4" 中的序号）。
 */
export function stripSportSuffix(courseName: string, sportName?: string): string {
  const name = normalizeText(courseName);
  const sport = normalizeText(sportName);
  if (!name) return '';

  if (sport) {
    const escaped = sport.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripped = name
      .replace(new RegExp(`\\s*[-—–_·:：/]\\s*${escaped}\\s*$`), '')
      .replace(new RegExp(`\\s*[（(\\[【]\\s*${escaped}\\s*[)）\\]】]\\s*$`), '')
      .trim();
    if (stripped) return stripped;
  }

  // 未显式传入 sportName 时，仅当末尾分隔段确为体育专项名（而非 -1/-2/-3/-4 序号）时才剥离
  const lastSep = name.match(/^(.*?)(\s*[-—–_·:：/]\s*)([^-—–_·:：/]+)$/);
  if (lastSep?.[1] && lastSep[3]) {
    const tailCandidate = cleanSportNameCandidate(lastSep[3]);
    if (tailCandidate) {
      return lastSep[1].trim();
    }
  }

  const lastBracket = name.match(/^(.*?)\s*[（(\[【]([^()（）\[\]【】]+)[)）\]】]\s*$/);
  if (lastBracket?.[1] && lastBracket[2]) {
    const tailCandidate = cleanSportNameCandidate(lastBracket[2]);
    if (tailCandidate && (PE_SPORT_KEYWORD_REGEX.test(tailCandidate) || !/^[男女]$/.test(tailCandidate))) {
      return lastBracket[1].trim();
    }
  }

  return name;
}

/**
 * 规范化体育课程分组标题：
 * - 对体育1 / 体育-1 / 体育Ⅰ / 大学体育IV 等分学期公共体育课，统一显示为「体育1」「体育2」「体育3」「体育4」；
 * - 对体育目标课程（长跑、200米游泳等）或体育俱乐部/保健体育，保留干净的课程原名。
 */
export function formatPeGroupName(
  courseNumber: string,
  courseName: string,
  sportName?: string,
): string {
  const tier = extractPeTier(courseNumber, courseName);
  if (tier !== null) {
    return `体育${tier}`;
  }
  return stripSportSuffix(courseName, sportName) || normalizeText(courseName);
}

/**
 * 规范化体育课程展示名：确保包含具体体育专项（如 "大学体育IV-羽毛球" / "体育-4-羽毛球"）且不重复拼接。
 */
export function formatPeCourseName(baseCourseName: string, sportName?: string): string {
  const base = normalizeText(baseCourseName);
  const sport = normalizeText(sportName);
  if (!sport) return base;
  if (!base) return sport;
  if (base.includes(sport)) return base;
  return `${base}-${sport}`;
}

/**
 * 统一全栈（xkfw / jwxt / courseResult / snapshot / demo）的课程归组键，
 * 体育课优先按课程编号归组（如 PHED109050::TYKC），缺失课程号时按标准「体育1~4」或干净课名归组。
 */
export function buildNormalizedCourseKey(
  courseNumber: string,
  courseName: string,
  classType: CoursePoolType,
  sportName?: string,
): string {
  const cno = normalizeText(courseNumber).toUpperCase();
  if (classType === 'TYKC') {
    if (cno) {
      return `${cno}::TYKC`;
    }
    const groupName = formatPeGroupName(cno, courseName, sportName);
    return `${groupName || normalizeText(courseName)}::TYKC`;
  }
  if (cno) {
    return `${cno}::NO`;
  }
  return `${normalizeText(courseName)}::${classType}`;
}

export interface PeDetectionInput {
  classType?: CoursePoolType;
  courseNumber?: string;
  courseName?: string;
  departmentName?: string;
  sportName?: string;
  courseTypeName?: string;
  courseNatureName?: string;
  publicCourseTypeCode?: string;
  publicCourseTypeName?: string;
  isPublicElective?: boolean;
}

/**
 * 精准判断某门课是否属于体育专项/公共体育课 (TYKC)。
 * 严防两类误判：
 * 1) 不误伤体育学院开设的「校公选通识核心/选修理论课」（带有明确 XGXKLBDM 06/07/08 且非大学体育必修/无 sportName）；
 * 2) 不误伤经管/法学/新媒体等非体育院系开设的「体育经济/体育法/体育新闻」等专业课。
 */
export function isPhysicalEducationCourse(input: PeDetectionInput): boolean {
  if (input.classType === 'TYKC') return true;

  const sport = normalizeText(input.sportName);
  if (sport) return true;

  const cno = normalizeText(input.courseNumber).toUpperCase();
  const name = normalizeText(input.courseName);
  const dept = normalizeText(input.departmentName);
  const pubCode = normalizeText(input.publicCourseTypeCode);
  const pubName = normalizeText(input.publicCourseTypeName);
  const typeText = [input.courseTypeName, input.courseNatureName, pubName]
    .map(normalizeText)
    .filter(Boolean)
    .join(' ');

  const isExplicitGeneralCategory =
    Boolean(pubCode && XJTU_ELECTIVE_CATEGORY_MAP[pubCode]) ||
    /基础通识|通识核心|通识选修|钱学森/.test(pubName);

  const isPeCourseNumber = PE_COURSE_NUMBER_REGEX.test(cno);
  const isPeDept = PE_DEPARTMENT_REGEX.test(dept);
  const isStrongPeName = PE_STRONG_NAME_REGEX.test(name);
  const isGeneralTheoryPeName = PE_GENERAL_THEORY_NAME_REGEX.test(name);

  // 若明确标注为校公选通识核心/选修理论课（06/07/08），除非本身是大学体育Ⅰ-Ⅳ或带体育专项，否则保留在 XGXK
  if (
    (isExplicitGeneralCategory || input.classType === 'XGXK' || input.isPublicElective) &&
    !isStrongPeName
  ) {
    return false;
  }

  if (isPeCourseNumber && !isGeneralTheoryPeName) {
    return true;
  }

  if (isStrongPeName) {
    return true;
  }

  if (isPeDept) {
    if (isGeneralTheoryPeName) return false;
    if (PE_SPORT_KEYWORD_REGEX.test(name) || /体育/.test(name) || /公共体育|体育必修|体育专项/.test(typeText)) {
      return true;
    }
    // 体育中心/体育学院开设的非校公选课程，默认归入体育课
    if (!input.isPublicElective && !isExplicitGeneralCategory) {
      return true;
    }
  }

  if (/公共体育|体育必修|体育专项|体育选项/.test(typeText)) {
    return true;
  }

  return false;
}

/**
 * 根据西交 xkfw / jwxt 返回的多源性质与类别字段，精准识别：
 * - 专业必修 (major_required)
 * - 专业选修 (major_elective)
 * - 通识核心 (general_core)
 * - 通识选修 (general_elective)
 * - 公共必修 (public_required)
 * - 跨专业选修 (cross_elective)
 * - 待细分性质 (unknown)
 */
export function classifyCourseNature(input: NatureClassificationInput): NatureClassificationResult {
  const officialSource: CourseNatureSource = input.fromJwxt ? 'jwxt' : 'xkfw';
  const pubCode = normalizeText(input.publicCourseTypeCode);
  const pubName = normalizeText(input.publicCourseTypeName);
  const natName = normalizeText(input.courseNatureName);
  const natCode = normalizeText(input.courseNatureCode);
  const typeName = normalizeText(input.courseTypeName);
  const typeCode = normalizeText(input.courseTypeCode);
  const courseNumber = normalizeText(input.courseNumber).toUpperCase();
  const courseName = normalizeText(input.courseName);

  const combined = [pubName, natName, typeName].filter(Boolean).join(' ');

  // 1. 优先通过明确的西交校公选代码 (06/07/08) 区分通识核心 vs 通识选修
  for (const code of [pubCode, typeCode, natCode]) {
    if (code && XJTU_ELECTIVE_CATEGORY_MAP[code]) {
      const hit = XJTU_ELECTIVE_CATEGORY_MAP[code];
      return {
        nature: hit.nature,
        source: officialSource,
        displayLabel: pubName || (isMeaningfulLabel(typeName) ? typeName : hit.label),
      };
    }
  }

  // 2. 体育专项 / 公共体育 (TYKC 或识别出的体育课)
  //    注意：体育课绝不应归为「专业选修 (major_elective)」或「跨专业选修 (cross_elective)」。
  const isPe = isPhysicalEducationCourse({
    classType: input.classType,
    courseNumber,
    courseName,
    departmentName: input.departmentName,
    sportName: input.sportName,
    courseTypeName: typeName,
    courseNatureName: natName,
    publicCourseTypeCode: pubCode,
    publicCourseTypeName: pubName,
    isPublicElective: input.isPublicElective,
  });

  if (isPe) {
    const isStandardRequiredPe =
      PE_REQUIRED_NAME_REGEX.test(courseName) || /^PHED1\d{3}/i.test(courseNumber);
    const explicitlyElective =
      (/选修|任选|公选|拓展/.test(combined) || /体育拓展|体育俱乐部|体育提高/.test(courseName)) &&
      !/必修/.test(combined) &&
      !isStandardRequiredPe;

    if (explicitlyElective) {
      return {
        nature: 'general_elective',
        source: isMeaningfulLabel(combined) ? officialSource : 'inferred',
        displayLabel: isMeaningfulLabel(natName)
          ? natName
          : isMeaningfulLabel(typeName)
            ? typeName
            : '体育选修',
      };
    }

    return {
      nature: 'public_required',
      source: isMeaningfulLabel(combined) ? officialSource : 'inferred',
      displayLabel: isMeaningfulLabel(natName)
        ? natName
        : isMeaningfulLabel(typeName)
          ? typeName
          : '公共体育必修',
    };
  }

  // 3. 通识类显式文本识别（覆盖 XGXK 以及来自 jwxt 的公选课）
  if (
    input.classType === 'XGXK' ||
    input.isPublicElective ||
    /通识|公选|钱学森/.test(combined)
  ) {
    if (/通识核心|核心通识|核心课|核心模块|类核心|\(核心\)|（核心）/.test(combined)) {
      return {
        nature: 'general_core',
        source: officialSource,
        displayLabel: pubName || typeName || '通识核心课',
      };
    }
    if (/通识选修|通识拓展|拓展课|类选修|钱学森|公选|任选|选修通识|一般通识|选修课/.test(combined)) {
      return {
        nature: 'general_elective',
        source: officialSource,
        displayLabel: pubName || typeName || '通识选修课',
      };
    }
    // 西交课程号常见前缀线索（仅作启发式兜底，明确标记 source = 'inferred'）
    if (courseNumber.startsWith('CORE')) {
      return {
        nature: 'general_core',
        source: 'inferred',
        displayLabel: isMeaningfulLabel(typeName) ? typeName : '通识核心（推断）',
      };
    }
    if (courseNumber.startsWith('GENL')) {
      return {
        nature: 'general_elective',
        source: 'inferred',
        displayLabel: isMeaningfulLabel(typeName) ? typeName : '通识选修（推断）',
      };
    }
    if (input.classType === 'XGXK') {
      return {
        nature: 'unknown',
        source: 'inferred',
        displayLabel: typeName || '基础通识（待区分核心/选修）',
      };
    }
  }

  // 4. 明确的公共必修 / 专业必修 / 专业选修文本
  if (/公共必修|公共基础必修|公共体育|通识必修|思政|思想政治|军事|体育必修/.test(combined)) {
    return {
      nature: 'public_required',
      source: officialSource,
      displayLabel: natName || typeName || '公共必修',
    };
  }

  if (/方案外|跨专业|跨学院|辅修/.test(combined) || input.classType === 'FAWKC') {
    return {
      nature: 'cross_elective',
      source: isMeaningfulLabel(combined) ? officialSource : 'inferred',
      displayLabel: isMeaningfulLabel(typeName) ? typeName : '跨专业选修',
    };
  }

  // 专业选修 / 限选 / 任选 / 模块选修 / 方向选修
  if (/专业选修|专业模块|专业方向|方向选修|模块选修|专业限选|专业任选|限选|任选|选修/.test(combined)) {
    return {
      nature: 'major_elective',
      source: officialSource,
      displayLabel: natName || typeName || '专业选修',
    };
  }

  // 专业必修 / 专业核心 / 学科大类必修 / 专业基础 / 必修
  if (/专业必修|专业核心|学科大类|大类基础|专业基础|专业主干|核心必修|必修/.test(combined)) {
    return {
      nature: 'major_required',
      source: officialSource,
      displayLabel: natName || typeName || '专业必修',
    };
  }

  // 5. 布尔/代码型必修字段
  if (input.isCompulsory === true) {
    return { nature: 'major_required', source: officialSource, displayLabel: '专业必修' };
  }
  if (input.isCompulsory === false) {
    return { nature: 'major_elective', source: officialSource, displayLabel: '专业选修' };
  }

  // 常见金智 KCXZDM / natureCode 兜底（部分版本 01=必修, 02/03=限选/任选）
  if (natCode === 'BX' || natCode === '必') {
    return { nature: 'major_required', source: officialSource, displayLabel: '专业必修' };
  }
  if (natCode === 'XX' || natCode === 'RX' || natCode === '选') {
    return { nature: 'major_elective', source: officialSource, displayLabel: '专业选修' };
  }

  // 6. 无法可靠区分时诚实标记为 unknown（待细分），避免把主修选修错当必修或反之
  return {
    nature: 'unknown',
    source: 'inferred',
    displayLabel: typeName || undefined,
  };
}

/**
 * 解析课程最终生效的细分性质（优先用户手动覆盖 > 课程自带字段 > 实时重新分类）
 */
export function resolveCourseNature(
  cls: CourseClass,
  overrides?: Record<string, CourseNature>,
): CourseNature {
  const manual = overrides?.[cls.courseKey];
  if (manual) return manual;
  if (cls.courseNature && cls.courseNature !== 'unknown') return cls.courseNature;
  return classifyCourseNature({
    classType: cls.classType,
    courseTypeName: cls.courseTypeName,
    courseTypeCode: cls.courseTypeCode,
    courseNatureName: cls.rawNatureLabel,
    courseNumber: cls.courseNumber,
    courseName: cls.courseName,
    departmentName: cls.departmentName,
    sportName: cls.sportName,
    fromJwxt: cls.dataSource === 'jwxt',
  }).nature;
}

const PRACTICE_OR_INTERNSHIP_REGEX =
  /(?:专业实习|生产实习|认识实习|毕业实习|工程实习|金工实习|电工电子实习|临床实习|综合实习|教育实习|顶岗实习|实习|社会实践|综合实践|集中实践|实践环节|课程设计|毕业设计|毕业论文|科研训练|工程训练|军事训练|军训|社会调查|创新创业实践)/;

export interface PracticeDetectionInput {
  courseName?: string;
  courseTypeName?: string;
  rawNatureLabel?: string;
  remark?: string;
  isPracticeCourse?: boolean;
}

/**
 * 识别实习 / 实践 / 课程设计 / 科研训练等通常不走本科教务教室排课系统的实践类课程。
 */
export function isPracticeOrInternshipCourse(input: PracticeDetectionInput): boolean {
  if (input.isPracticeCourse) return true;
  const text = [input.courseName, input.courseTypeName, input.rawNatureLabel, input.remark]
    .map(normalizeText)
    .filter(Boolean)
    .join(' ');
  return PRACTICE_OR_INTERNSHIP_REGEX.test(text);
}

/**
 * 判断课程当前是否缺乏固定星期/节次排课数据（无法直接渲染在周课表节次格子内）。
 */
export function isUnscheduledCourse(cls: Pick<CourseClass, 'sessions'>): boolean {
  return !cls.sessions || cls.sessions.length === 0;
}

/** 课程浏览默认展示主修推荐、方案内跨选与本学期方案内体育，其他池仍可单独查看。 */
export type CoursePoolFilter = 'ALL' | 'IN_PLAN' | 'PRESELECTED' | CoursePoolType;

export interface CoursePoolFilterOptions {
  /** 属于学生本人选课池/已选的体育课程键集合，避免纯教务全校跨年级体育班淹没首屏 */
  inPlanPeKeys?: ReadonlySet<string>;
}

/**
 * 收集属于学生本人选课池/已选（非纯教务跨年级）的体育课程键，与 deriveTrainingPlanFromCatalog 口径严格一致。
 */
export function collectInPlanPeCourseKeys(
  courses: ReadonlyArray<Pick<CourseClass, 'classType' | 'dataSource' | 'isPreselected' | 'courseKey'>>,
): Set<string> {
  const keys = new Set<string>();
  for (const c of courses) {
    if (c.classType === 'TYKC' && c.courseKey && (c.dataSource !== 'jwxt' || c.isPreselected)) {
      keys.add(c.courseKey);
    }
  }
  return keys;
}

export function matchesCoursePoolFilter(
  course: Pick<CourseClass, 'classType' | 'isPreselected'> &
    Partial<Pick<CourseClass, 'courseKey' | 'dataSource'>>,
  filter: CoursePoolFilter,
  options?: CoursePoolFilterOptions,
): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'IN_PLAN') {
    if (course.classType === 'TJKC' || course.classType === 'FANKC') return true;
    if (course.classType === 'TYKC') {
      if (course.isPreselected) return true;
      if (options?.inPlanPeKeys) {
        return Boolean(course.courseKey && options.inPlanPeKeys.has(course.courseKey));
      }
      return course.dataSource !== 'jwxt';
    }
    return false;
  }
  if (filter === 'PRESELECTED') return Boolean(course.isPreselected);
  return course.classType === filter;
}
