import type {
  CourseClass,
  CourseNature,
  CourseNatureSource,
  CoursePoolType,
} from './types.js';
import { asTrimmedString } from './valueParsers.js';

interface NatureClassificationInput {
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

interface NatureClassificationResult {
  nature: CourseNature;
  source: CourseNatureSource;
  displayLabel?: string;
}

interface PeDetectionInput {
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

interface PracticeDetectionInput {
  courseName?: string;
  courseTypeName?: string;
  rawNatureLabel?: string;
  remark?: string;
  isPracticeCourse?: boolean;
}

const MAX_SPORT_NAME_LENGTH = 24;

/** 西交教务系统 (jwxt) / 选课系统 (xkfw) 已知通识选修类别代码映射 */
const XJTU_ELECTIVE_CATEGORY_MAP: Record<string, { label: string; nature: CourseNature }> = {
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
const PE_GENERAL_THEORY_NAME_REGEX =
  /(?:体育文化|体育欣赏|体育赏析|奥林匹克|运动营养|运动心理学|体育史|体育法|体育产业|体育经济|体育管理|体育新闻)/;
const PE_SPORT_KEYWORD_REGEX =
  /(?:篮球|足球|排球|羽毛球|乒乓球|网球|游泳|健美操|武术|太极拳?|瑜伽|跆拳道|击剑|射箭|赛艇|跑酷|定向越野|健美|啦啦操|体育舞蹈|交谊舞|拉丁舞|街舞|健身气功|壁球|棒垒球|棒球|垒球|橄榄球|攀岩|滑冰|轮滑|散打|搏击|拳击|舞龙舞狮|龙舟|匹克球|飞盘|普拉提|形体|体能|田径|中长跑|越野跑|滑板|射艺|柔道|空手道|木兰拳|八段锦|跳绳|花样跳绳|毽球|板球|曲棍球|冰壶|旱地冰球|高尔夫|台球|斯诺克|气排球|手球|水球|冬泳|防身术|女子防身|男子健美|女子塑形|保健)/;
const NON_SPORT_TOKEN_REGEX =
  /^(?:[A-Za-z]{0,6}\d+[A-Za-z0-9]*|第?\d+班?|[一二三四五六七八九十]+|[ⅠⅡⅢⅣⅤⅥ]+|I{1,3}|IV|V|VI|全校|通识|必修|选修|公选|重修|辅修|理论|实验|实践|上|下|中|春|秋|兴庆|雁塔|曲江|苏州|创新港)$/i;
const PRACTICE_OR_INTERNSHIP_REGEX =
  /(?:专业实习|生产实习|认识实习|毕业实习|工程实习|金工实习|电工电子实习|临床实习|综合实习|教育实习|顶岗实习|实习|社会实践|综合实践|集中实践|实践环节|课程设计|毕业设计|毕业论文|科研训练|工程训练|军事训练|军训|社会调查|创新创业实践)/;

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

function isMeaningfulLabel(text: string): boolean {
  return Boolean(text) && !GENERIC_POOL_LABELS.has(text);
}

function pickSportFromBrackets(text: string): string {
  const matches = Array.from(text.matchAll(/[（(\[【]([^()（）\[\]【】]+)[)）\]】]/g));
  for (let i = matches.length - 1; i >= 0; i--) {
    const cleaned = cleanSportNameCandidate(matches[i][1]);
    if (cleaned && (PE_SPORT_KEYWORD_REGEX.test(cleaned) || !/^[男女]$/.test(cleaned))) {
      return cleaned;
    }
  }
  return '';
}

/**
 * 提取体育课对应的学期序号（体育1/体育2/体育3/体育4 -> 1..4，非分学期体育返回 null）。
 */
export function extractPeTier(courseNumber?: string, courseName?: string): number | null {
  const courseCode = asTrimmedString(courseNumber).toUpperCase();
  if (courseCode && XJTU_PE_NUMBER_TIER_MAP[courseCode]) {
    return XJTU_PE_NUMBER_TIER_MAP[courseCode];
  }

  const name = asTrimmedString(courseName);
  if (name) {
    const match = name.match(
      /(?:大学|公共)?体育\s*[-—–_·]?\s*[（(]?\s*(IV|VI|III|II|I|V|[ⅠⅡⅢⅣⅤⅥ]|[1-6](?!\d)|[一二三四五六])\s*[）)]?(?=$|[\s\-—–_·:：/（(\[【])/i,
    );
    if (match?.[1]) {
      const tier = TIER_TOKEN_MAP[match[1].toUpperCase()];
      if (tier) return tier;
    }
  }

  const codeTierMatch = courseCode.match(/^(?:PHED|PE)100([1-4])$/i);
  return codeTierMatch?.[1] ? Number(codeTierMatch[1]) : null;
}

/**
 * 清洗候选体育专项名称，过滤课序号/班号/纯数字/学期罗马数字等噪声。
 */
export function cleanSportNameCandidate(raw?: string): string {
  const trimmed = asTrimmedString(raw)
    .replace(/^(?:体育项目|专项名称|项目名称|专项|项目)\s*[:：]\s*/, '')
    .replace(/^\s*[-—–_·:：/]+\s*/, '')
    .replace(/\s*[-—–_·:：/]+\s*$/, '')
    .replace(/(?:教学班|班级|班)?\s*[-—–_]?\s*\d{1,3}\s*班?$/, '')
    .trim();

  if (
    !trimmed ||
    trimmed.length > MAX_SPORT_NAME_LENGTH ||
    NON_SPORT_TOKEN_REGEX.test(trimmed) ||
    /^(?:大学|公共)?体育(?:[ⅠⅡⅢⅣI1-6（）()一二三四]+)?$/i.test(trimmed)
  ) {
    return '';
  }
  return trimmed;
}

/**
 * 从课程名 / 教学班名 / 备注中尝试提取体育专项名称（如 "体育-4-羽毛球" / "大学体育IV(羽毛球)"）。
 * 严防把 "体育-1" ~ "体育-4" 中的序号误当成专项名。
 */
export function extractSportNameFromText(
  courseName?: string,
  teachingClassName?: string,
  remark?: string,
): string {
  const baseCourse = asTrimmedString(courseName);
  const className = asTrimmedString(teachingClassName);
  const candidates = [baseCourse, className].filter(Boolean);

  for (const text of candidates) {
    const pePrefixMatch = text.match(PE_PREFIX_REGEX);
    if (pePrefixMatch && pePrefixMatch[0].length < text.length) {
      const remainder = text.slice(pePrefixMatch[0].length).trim();
      const separatorMatch = remainder.match(/^[-—–_·:：/]\s*(.+)$/);
      if (separatorMatch?.[1]) {
        const cleaned = cleanSportNameCandidate(separatorMatch[1]);
        if (cleaned) return cleaned;
      }
      const fromRemainderBrackets = pickSportFromBrackets(remainder);
      if (fromRemainderBrackets) return fromRemainderBrackets;
    }

    if (baseCourse && text !== baseCourse && text.startsWith(baseCourse)) {
      const remainder = text.slice(baseCourse.length).replace(/^\s*[-—–_·:：/]\s*/, '');
      const cleaned = cleanSportNameCandidate(remainder);
      if (cleaned) return cleaned;
    }

    const fromBrackets = pickSportFromBrackets(text);
    if (fromBrackets) return fromBrackets;

    if (
      text === className &&
      !/^(?:大学|公共)?体育/.test(text) &&
      PE_SPORT_KEYWORD_REGEX.test(text)
    ) {
      const cleaned = cleanSportNameCandidate(text);
      if (cleaned) return cleaned;
    }
  }

  const remarkText = asTrimmedString(remark);
  if (remarkText) {
    const match = remarkText.match(
      /(?:体育项目|运动项目|专项名称|体育专项|专项)\s*[:：]\s*([^,，;；。\s/|]+)/,
    );
    if (match?.[1]) {
      const cleaned = cleanSportNameCandidate(match[1]);
      if (cleaned) return cleaned;
    }
  }

  return '';
}

/**
 * 去除体育课程名末尾的专项后缀，返回干净的基础课程名（同时完整保留 "体育-1" ~ "体育-4" 序号）。
 */
export function stripSportSuffix(courseName: string, sportName?: string): string {
  const name = asTrimmedString(courseName);
  const sport = asTrimmedString(sportName);
  if (!name) return '';

  if (sport) {
    const escaped = sport.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripped = name
      .replace(new RegExp(`\\s*[-—–_·:：/]\\s*${escaped}\\s*$`), '')
      .replace(new RegExp(`\\s*[（(\\[【]\\s*${escaped}\\s*[)）\\]】]\\s*$`), '')
      .trim();
    if (stripped) return stripped;
  }

  const lastSep = name.match(/^(.*?)(\s*[-—–_·:：/]\s*)([^-—–_·:：/]+)$/);
  if (lastSep?.[1] && lastSep[3] && cleanSportNameCandidate(lastSep[3])) {
    return lastSep[1].trim();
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
 * 规范化体育课程分组标题：分学期公共体育课统一显示为「体育1」~「体育4」，其余保留干净原名。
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
  return stripSportSuffix(courseName, sportName) || asTrimmedString(courseName);
}

/**
 * 规范化体育课程展示名：确保包含具体体育专项（如 "大学体育IV-羽毛球"）且不重复拼接。
 */
export function formatPeCourseName(baseCourseName: string, sportName?: string): string {
  const base = asTrimmedString(baseCourseName);
  const sport = asTrimmedString(sportName);
  if (!sport) return base;
  if (!base) return sport;
  return base.includes(sport) ? base : `${base}-${sport}`;
}

/**
 * 统一全栈（xkfw / jwxt / courseResult / snapshot / demo）的课程归组键。
 * 体育课优先按课程编号归组（如 PHED109050::TYKC），缺失课程号时按标准「体育1~4」或干净课名归组。
 */
export function buildNormalizedCourseKey(
  courseNumber: string,
  courseName: string,
  classType: CoursePoolType,
  sportName?: string,
): string {
  const courseCode = asTrimmedString(courseNumber).toUpperCase();
  if (classType === 'TYKC') {
    if (courseCode) return `${courseCode}::TYKC`;
    const groupName = formatPeGroupName(courseCode, courseName, sportName);
    return `${groupName || asTrimmedString(courseName)}::TYKC`;
  }
  if (courseCode) return `${courseCode}::NO`;
  return `${asTrimmedString(courseName)}::${classType}`;
}

/**
 * 精准判断某门课是否属于体育专项/公共体育课 (TYKC)。
 * 避免误伤体育学院开设的通识理论课（06/07/08）及非体育院系开设的「体育经济/体育法/体育新闻」专业课。
 */
export function isPhysicalEducationCourse(input: PeDetectionInput): boolean {
  if (input.classType === 'TYKC' || Boolean(asTrimmedString(input.sportName))) {
    return true;
  }

  const courseCode = asTrimmedString(input.courseNumber).toUpperCase();
  const name = asTrimmedString(input.courseName);
  const department = asTrimmedString(input.departmentName);
  const publicCode = asTrimmedString(input.publicCourseTypeCode);
  const publicName = asTrimmedString(input.publicCourseTypeName);
  const typeText = [input.courseTypeName, input.courseNatureName, publicName]
    .map(asTrimmedString)
    .filter(Boolean)
    .join(' ');

  const isExplicitGeneralCategory =
    Boolean(publicCode && XJTU_ELECTIVE_CATEGORY_MAP[publicCode]) ||
    /基础通识|通识核心|通识选修|钱学森/.test(publicName);
  const isStrongPeName = PE_STRONG_NAME_REGEX.test(name);

  if (
    (isExplicitGeneralCategory || input.classType === 'XGXK' || input.isPublicElective) &&
    !isStrongPeName
  ) {
    return false;
  }

  const isGeneralTheoryPeName = PE_GENERAL_THEORY_NAME_REGEX.test(name);
  if (isStrongPeName || (PE_COURSE_NUMBER_REGEX.test(courseCode) && !isGeneralTheoryPeName)) {
    return true;
  }

  if (PE_DEPARTMENT_REGEX.test(department)) {
    if (isGeneralTheoryPeName) return false;
    return (
      PE_SPORT_KEYWORD_REGEX.test(name) ||
      /体育/.test(name) ||
      /公共体育|体育必修|体育专项/.test(typeText) ||
      (!input.isPublicElective && !isExplicitGeneralCategory)
    );
  }

  return /公共体育|体育必修|体育专项|体育选项/.test(typeText);
}

/**
 * 根据西交 xkfw / jwxt 返回的多源性质与类别字段，精准识别课程细分性质。
 */
export function classifyCourseNature(input: NatureClassificationInput): NatureClassificationResult {
  const officialSource: CourseNatureSource = input.fromJwxt ? 'jwxt' : 'xkfw';
  const publicCode = asTrimmedString(input.publicCourseTypeCode);
  const publicName = asTrimmedString(input.publicCourseTypeName);
  const natureName = asTrimmedString(input.courseNatureName);
  const natureCode = asTrimmedString(input.courseNatureCode);
  const typeName = asTrimmedString(input.courseTypeName);
  const typeCode = asTrimmedString(input.courseTypeCode);
  const courseNumber = asTrimmedString(input.courseNumber).toUpperCase();
  const courseName = asTrimmedString(input.courseName);
  const combined = [publicName, natureName, typeName].filter(Boolean).join(' ');

  for (const code of [publicCode, typeCode, natureCode]) {
    const matched = code ? XJTU_ELECTIVE_CATEGORY_MAP[code] : undefined;
    if (matched) {
      return {
        nature: matched.nature,
        source: officialSource,
        displayLabel: publicName || (isMeaningfulLabel(typeName) ? typeName : matched.label),
      };
    }
  }

  const isPe = isPhysicalEducationCourse({
    classType: input.classType,
    courseNumber,
    courseName,
    departmentName: input.departmentName,
    sportName: input.sportName,
    courseTypeName: typeName,
    courseNatureName: natureName,
    publicCourseTypeCode: publicCode,
    publicCourseTypeName: publicName,
    isPublicElective: input.isPublicElective,
  });

  if (isPe) {
    const isStandardRequiredPe =
      PE_REQUIRED_NAME_REGEX.test(courseName) || /^PHED1\d{3}/i.test(courseNumber);
    const isExplicitlyElective =
      (/选修|任选|公选|拓展/.test(combined) || /体育拓展|体育俱乐部|体育提高/.test(courseName)) &&
      !/必修/.test(combined) &&
      !isStandardRequiredPe;
    const fallbackLabel = isExplicitlyElective ? '体育选修' : '公共体育必修';

    return {
      nature: isExplicitlyElective ? 'general_elective' : 'public_required',
      source: isMeaningfulLabel(combined) ? officialSource : 'inferred',
      displayLabel: isMeaningfulLabel(natureName)
        ? natureName
        : isMeaningfulLabel(typeName)
          ? typeName
          : fallbackLabel,
    };
  }

  if (
    input.classType === 'XGXK' ||
    input.isPublicElective ||
    /通识|公选|钱学森/.test(combined)
  ) {
    if (/通识核心|核心通识|核心课|核心模块|类核心|\(核心\)|（核心）/.test(combined)) {
      return {
        nature: 'general_core',
        source: officialSource,
        displayLabel: publicName || typeName || '通识核心课',
      };
    }
    if (/通识选修|通识拓展|拓展课|类选修|钱学森|公选|任选|选修通识|一般通识|选修课/.test(combined)) {
      return {
        nature: 'general_elective',
        source: officialSource,
        displayLabel: publicName || typeName || '通识选修课',
      };
    }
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

  if (/公共必修|公共基础必修|公共体育|通识必修|思政|思想政治|军事|体育必修/.test(combined)) {
    return {
      nature: 'public_required',
      source: officialSource,
      displayLabel: natureName || typeName || '公共必修',
    };
  }

  if (/方案外|跨专业|跨学院|辅修/.test(combined) || input.classType === 'FAWKC') {
    return {
      nature: 'cross_elective',
      source: isMeaningfulLabel(combined) ? officialSource : 'inferred',
      displayLabel: isMeaningfulLabel(typeName) ? typeName : '跨专业选修',
    };
  }

  if (/专业选修|专业模块|专业方向|方向选修|模块选修|专业限选|专业任选|限选|任选|选修/.test(combined)) {
    return {
      nature: 'major_elective',
      source: officialSource,
      displayLabel: natureName || typeName || '专业选修',
    };
  }

  if (/专业必修|专业核心|学科大类|大类基础|专业基础|专业主干|核心必修|必修/.test(combined)) {
    return {
      nature: 'major_required',
      source: officialSource,
      displayLabel: natureName || typeName || '专业必修',
    };
  }

  if (input.isCompulsory === true || natureCode === 'BX' || natureCode === '必') {
    return { nature: 'major_required', source: officialSource, displayLabel: '专业必修' };
  }
  if (
    input.isCompulsory === false ||
    natureCode === 'XX' ||
    natureCode === 'RX' ||
    natureCode === '选'
  ) {
    return { nature: 'major_elective', source: officialSource, displayLabel: '专业选修' };
  }

  return {
    nature: 'unknown',
    source: 'inferred',
    displayLabel: typeName || undefined,
  };
}

/**
 * 解析课程最终生效的细分性质（优先用户手动覆盖 > 课程自带字段 > 实时重新分类）。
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

/**
 * 识别实习 / 实践 / 课程设计 / 科研训练等通常不走本科教务教室排课系统的实践类课程。
 */
export function isPracticeOrInternshipCourse(input: PracticeDetectionInput): boolean {
  if (input.isPracticeCourse) return true;
  const text = [input.courseName, input.courseTypeName, input.rawNatureLabel, input.remark]
    .map(asTrimmedString)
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

/** 课程浏览筛选池类型 */
export type CoursePoolFilter = 'ALL' | 'IN_PLAN' | 'PRESELECTED' | CoursePoolType;

interface CoursePoolFilterOptions {
  /** 属于学生本人选课池/已选的体育课程键集合，避免纯教务全校跨年级体育班淹没首屏 */
  inPlanPeKeys?: ReadonlySet<string>;
}

/**
 * 收集属于学生本人选课池/已选（非纯教务跨年级）的体育课程键，供目录默认过滤与培养计划推导统一复用。
 */
export function collectInPlanPeCourseKeys(
  courses: ReadonlyArray<Pick<CourseClass, 'classType' | 'dataSource' | 'isPreselected' | 'courseKey'>>,
): Set<string> {
  const keys = new Set<string>();
  for (const course of courses) {
    if (
      course.classType === 'TYKC' &&
      course.courseKey &&
      (course.dataSource !== 'jwxt' || course.isPreselected)
    ) {
      keys.add(course.courseKey);
    }
  }
  return keys;
}

/**
 * 判断课程是否命中指定的选课池筛选条件。
 */
export function matchesCoursePoolFilter(
  course: Pick<CourseClass, 'classType' | 'isPreselected'> &
    Partial<Pick<CourseClass, 'courseKey' | 'dataSource'>>,
  filter: CoursePoolFilter,
  options?: CoursePoolFilterOptions,
): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'PRESELECTED') return Boolean(course.isPreselected);
  if (filter !== 'IN_PLAN') return course.classType === filter;

  if (course.classType === 'TJKC' || course.classType === 'FANKC') return true;
  if (course.classType !== 'TYKC') return false;
  if (course.isPreselected) return true;
  if (options?.inPlanPeKeys) {
    return Boolean(course.courseKey && options.inPlanPeKeys.has(course.courseKey));
  }
  return course.dataSource !== 'jwxt';
}
