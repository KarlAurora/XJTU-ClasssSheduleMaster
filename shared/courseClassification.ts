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

function normalizeText(s?: string): string {
  return (s || '').trim();
}

function isMeaningfulLabel(s: string): boolean {
  return Boolean(s) && !GENERIC_POOL_LABELS.has(s);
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

  // 2. 通识类显式文本识别（覆盖 XGXK 以及来自 jwxt 的公选课）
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

  // 3. 体育专项 (TYKC)
  if (input.classType === 'TYKC') {
    if (/选修/.test(combined) && !/必修/.test(combined)) {
      return { nature: 'major_elective', source: officialSource, displayLabel: typeName };
    }
    return {
      nature: 'public_required',
      source: isMeaningfulLabel(combined) ? officialSource : 'inferred',
      displayLabel: isMeaningfulLabel(typeName) ? typeName : '公共体育必修',
    };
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
    fromJwxt: cls.dataSource === 'jwxt',
  }).nature;
}
