/**
 * 常量库的离线内置数据与检索逻辑（三端共享，纯函数，无 node / DOM 依赖）。
 *
 * 数据来源：
 *   - 物理常量：CODATA 2018 推荐值；标 exact 的是 2019 年新 SI 的定义值，没有不确定度；
 *   - 元素原子量：IUPAC 2021 标准原子量，放射性元素取最长寿命同位素的质量数；
 *   - 化学 / 数学 / 天文：教科书通用值，个别量给出数量级以说明来源。
 *
 * 数值一律以 number 存储，展示与复制由 formatValueNumber 统一生成，
 * 这样「2.997 924 58 × 10⁸」和可粘回计算器的「2.99792458e8」不会两处各写一套。
 */

export type ConstantCategory = '物理' | '化学' | '数学' | '天文地球' | '元素'

/** 分组展示顺序 */
export const CONSTANT_CATEGORIES: ConstantCategory[] = ['物理', '化学', '数学', '天文地球', '元素']

/** 侧栏用的分组说明 */
export const CATEGORY_HINTS: Record<ConstantCategory, string> = {
  物理: 'CODATA 2018 推荐值',
  化学: 'IUPAC / 常用摩尔质量',
  数学: '常用数学常数',
  天文地球: '天文与地球常用量',
  元素: '118 种元素的相对原子质量'
}

export interface LibConstant {
  id: string
  /** 中文名 */
  name: string
  /** 符号，可为空（如元素的中文名） */
  symbol: string
  value: number
  unit: string
  /** 标准不确定度（CODATA 括号里的数字） */
  uncertainty?: number
  /** 定义值 / 精确值，没有不确定度 */
  exact?: boolean
  category: ConstantCategory
  /** 检索别名：英文名、旧符号、俗称 */
  aliases?: string[]
  /** 元素条目：英文名（非中文界面直接用它，省一份四语元素表） */
  nameEn?: string
  /** 元素条目的原子序数；有值时界面按当前语言拼「原子序数 N · 相对原子质量」 */
  elementZ?: number
  /** 元素条目：数据取最长寿命同位素质量数（界面要加说明） */
  radioactive?: boolean
  note?: string
  source: string
}

/* ------------------------------ 元素周期表 ------------------------------- */
/** [原子序数, 符号, 中文名, 英文名, 相对原子质量] */
type ElementTuple = [number, string, string, string, number]

/**
 * 104–118 号元素的中文名都在 CJK 扩展 B 区，多数系统字体缺字形（会显示成方框），
 * 因此这些元素只保留英文名，避免界面出现「豆腐块」。
 */
const ELEMENT_ROWS: ElementTuple[] = [
  [1, 'H', '氢', 'Hydrogen', 1.008],
  [2, 'He', '氦', 'Helium', 4.002602],
  [3, 'Li', '锂', 'Lithium', 6.94],
  [4, 'Be', '铍', 'Beryllium', 9.0121831],
  [5, 'B', '硼', 'Boron', 10.81],
  [6, 'C', '碳', 'Carbon', 12.011],
  [7, 'N', '氮', 'Nitrogen', 14.007],
  [8, 'O', '氧', 'Oxygen', 15.999],
  [9, 'F', '氟', 'Fluorine', 18.998403163],
  [10, 'Ne', '氖', 'Neon', 20.1797],
  [11, 'Na', '钠', 'Sodium', 22.98976928],
  [12, 'Mg', '镁', 'Magnesium', 24.305],
  [13, 'Al', '铝', 'Aluminium', 26.9815385],
  [14, 'Si', '硅', 'Silicon', 28.085],
  [15, 'P', '磷', 'Phosphorus', 30.973761998],
  [16, 'S', '硫', 'Sulfur', 32.06],
  [17, 'Cl', '氯', 'Chlorine', 35.45],
  [18, 'Ar', '氩', 'Argon', 39.948],
  [19, 'K', '钾', 'Potassium', 39.0983],
  [20, 'Ca', '钙', 'Calcium', 40.078],
  [21, 'Sc', '钪', 'Scandium', 44.955908],
  [22, 'Ti', '钛', 'Titanium', 47.867],
  [23, 'V', '钒', 'Vanadium', 50.9415],
  [24, 'Cr', '铬', 'Chromium', 51.9961],
  [25, 'Mn', '锰', 'Manganese', 54.938044],
  [26, 'Fe', '铁', 'Iron', 55.845],
  [27, 'Co', '钴', 'Cobalt', 58.933194],
  [28, 'Ni', '镍', 'Nickel', 58.6934],
  [29, 'Cu', '铜', 'Copper', 63.546],
  [30, 'Zn', '锌', 'Zinc', 65.38],
  [31, 'Ga', '镓', 'Gallium', 69.723],
  [32, 'Ge', '锗', 'Germanium', 72.63],
  [33, 'As', '砷', 'Arsenic', 74.921595],
  [34, 'Se', '硒', 'Selenium', 78.971],
  [35, 'Br', '溴', 'Bromine', 79.904],
  [36, 'Kr', '氪', 'Krypton', 83.798],
  [37, 'Rb', '铷', 'Rubidium', 85.4678],
  [38, 'Sr', '锶', 'Strontium', 87.62],
  [39, 'Y', '钇', 'Yttrium', 88.90584],
  [40, 'Zr', '锆', 'Zirconium', 91.224],
  [41, 'Nb', '铌', 'Niobium', 92.90637],
  [42, 'Mo', '钼', 'Molybdenum', 95.95],
  [43, 'Tc', '锝', 'Technetium', 98],
  [44, 'Ru', '钌', 'Ruthenium', 101.07],
  [45, 'Rh', '铑', 'Rhodium', 102.9055],
  [46, 'Pd', '钯', 'Palladium', 106.42],
  [47, 'Ag', '银', 'Silver', 107.8682],
  [48, 'Cd', '镉', 'Cadmium', 112.414],
  [49, 'In', '铟', 'Indium', 114.818],
  [50, 'Sn', '锡', 'Tin', 118.71],
  [51, 'Sb', '锑', 'Antimony', 121.76],
  [52, 'Te', '碲', 'Tellurium', 127.6],
  [53, 'I', '碘', 'Iodine', 126.90447],
  [54, 'Xe', '氙', 'Xenon', 131.293],
  [55, 'Cs', '铯', 'Caesium', 132.90545196],
  [56, 'Ba', '钡', 'Barium', 137.327],
  [57, 'La', '镧', 'Lanthanum', 138.90547],
  [58, 'Ce', '铈', 'Cerium', 140.116],
  [59, 'Pr', '镨', 'Praseodymium', 140.90766],
  [60, 'Nd', '钕', 'Neodymium', 144.242],
  [61, 'Pm', '钷', 'Promethium', 145],
  [62, 'Sm', '钐', 'Samarium', 150.36],
  [63, 'Eu', '铕', 'Europium', 151.964],
  [64, 'Gd', '钆', 'Gadolinium', 157.25],
  [65, 'Tb', '铽', 'Terbium', 158.92535],
  [66, 'Dy', '镝', 'Dysprosium', 162.5],
  [67, 'Ho', '钬', 'Holmium', 164.93033],
  [68, 'Er', '铒', 'Erbium', 167.259],
  [69, 'Tm', '铥', 'Thulium', 168.93422],
  [70, 'Yb', '镱', 'Ytterbium', 173.045],
  [71, 'Lu', '镥', 'Lutetium', 174.9668],
  [72, 'Hf', '铪', 'Hafnium', 178.49],
  [73, 'Ta', '钽', 'Tantalum', 180.94788],
  [74, 'W', '钨', 'Tungsten', 183.84],
  [75, 'Re', '铼', 'Rhenium', 186.207],
  [76, 'Os', '锇', 'Osmium', 190.23],
  [77, 'Ir', '铱', 'Iridium', 192.217],
  [78, 'Pt', '铂', 'Platinum', 195.084],
  [79, 'Au', '金', 'Gold', 196.966569],
  [80, 'Hg', '汞', 'Mercury', 200.592],
  [81, 'Tl', '铊', 'Thallium', 204.38],
  [82, 'Pb', '铅', 'Lead', 207.2],
  [83, 'Bi', '铋', 'Bismuth', 208.9804],
  [84, 'Po', '钋', 'Polonium', 209],
  [85, 'At', '砹', 'Astatine', 210],
  [86, 'Rn', '氡', 'Radon', 222],
  [87, 'Fr', '钫', 'Francium', 223],
  [88, 'Ra', '镭', 'Radium', 226],
  [89, 'Ac', '锕', 'Actinium', 227],
  [90, 'Th', '钍', 'Thorium', 232.0377],
  [91, 'Pa', '镤', 'Protactinium', 231.03588],
  [92, 'U', '铀', 'Uranium', 238.02891],
  [93, 'Np', '镎', 'Neptunium', 237],
  [94, 'Pu', '钚', 'Plutonium', 244],
  [95, 'Am', '镅', 'Americium', 243],
  [96, 'Cm', '锔', 'Curium', 247],
  [97, 'Bk', '锫', 'Berkelium', 247],
  [98, 'Cf', '锎', 'Californium', 251],
  [99, 'Es', '锿', 'Einsteinium', 252],
  [100, 'Fm', '镄', 'Fermium', 257],
  [101, 'Md', '钔', 'Mendelevium', 258],
  [102, 'No', '锘', 'Nobelium', 259],
  [103, 'Lr', '铹', 'Lawrencium', 266],
  [104, 'Rf', '', 'Rutherfordium', 267],
  [105, 'Db', '', 'Dubnium', 268],
  [106, 'Sg', '', 'Seaborgium', 269],
  [107, 'Bh', '', 'Bohrium', 270],
  [108, 'Hs', '', 'Hassium', 269],
  [109, 'Mt', '', 'Meitnerium', 278],
  [110, 'Ds', '', 'Darmstadtium', 281],
  [111, 'Rg', '', 'Roentgenium', 282],
  [112, 'Cn', '', 'Copernicium', 285],
  [113, 'Nh', '', 'Nihonium', 286],
  [114, 'Fl', '', 'Flerovium', 289],
  [115, 'Mc', '', 'Moscovium', 290],
  [116, 'Lv', '', 'Livermorium', 293],
  [117, 'Ts', '', 'Tennessine', 294],
  [118, 'Og', '', 'Oganesson', 294]
]

export interface ElementRow {
  z: number
  symbol: string
  nameZh: string
  nameEn: string
  weight: number
  /** true 表示该值是最长寿命同位素的质量数，不是标准原子量 */
  massNumber: boolean
}

/** 只有同位素质量数、没有标准原子量的元素 */
const MASS_NUMBER_ELEMENTS = new Set<number>([
  43, 61, 84, 85, 86, 87, 88, 89, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106,
  107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118
])

export const ELEMENTS: ElementRow[] = ELEMENT_ROWS.map(
  ([z, symbol, nameZh, nameEn, weight]) => ({
    z,
    symbol,
    nameZh,
    nameEn,
    weight,
    massNumber: MASS_NUMBER_ELEMENTS.has(z)
  })
)

/** 元素在界面上的叫法：中文名优先，没有中文名的用英文名 */
export function elementLabel(element: ElementRow): string {
  return element.nameZh || element.nameEn
}

/**
 * 按中文名 / 英文名 / 元素符号找元素。
 * 允许输入「铁」「Fe」「fe」「iron」「IRON」，也允许「26 号元素」这种写法。
 */
export function findElement(query: string): ElementRow | null {
  const raw = query.trim()
  if (!raw) return null

  const text = raw.toLowerCase().replace(/\s+/g, '')
  const bySymbol = ELEMENTS.find((item) => item.symbol.toLowerCase() === text)
  if (bySymbol) return bySymbol

  const byName = ELEMENTS.find(
    (item) => item.nameZh === raw || item.nameEn.toLowerCase() === text
  )
  if (byName) return byName

  const ordinal = text.match(/^(\d{1,3})(号元素|号)?$/)
  if (ordinal) {
    const z = Number(ordinal[1])
    const hit = ELEMENTS.find((item) => item.z === z)
    if (hit) return hit
  }

  return null
}

/* -------------------------------- 物理常量 -------------------------------- */
function pc(
  id: string,
  name: string,
  symbol: string,
  value: number,
  unit: string,
  extra: Partial<LibConstant> = {}
): LibConstant {
  return { id, name, symbol, value, unit, category: '物理', source: 'CODATA 2018', ...extra }
}

const SI_DEFINED = '国际单位制定义值（2019 起）'

const PHYSICAL: LibConstant[] = [
  pc('light-speed', '真空光速', 'c', 2.99792458e8, 'm·s⁻¹', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['光速', 'speed of light', '电磁波速度'],
    note: '任何惯性系中都相同，长度基准'
  }),
  pc('planck', '普朗克常量', 'h', 6.62607015e-34, 'J·s', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['planck constant', '普朗克常数'],
    note: '光子能量 E = hν'
  }),
  pc('hbar', '约化普朗克常量', 'ħ', 1.054571817e-34, 'J·s', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['h-bar', 'hbar', '狄拉克常量'],
    note: 'ħ = h / 2π'
  }),
  pc('elementary-charge', '元电荷', 'e', 1.602176634e-19, 'C', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['电子电量', 'elementary charge', '基本电荷'],
    note: '质子电荷为 +e，电子为 −e'
  }),
  pc('boltzmann', '玻尔兹曼常量', 'k', 1.380649e-23, 'J·K⁻¹', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['boltzmann constant', '玻尔兹曼常数'],
    note: '热运动能量尺度，室温 kT ≈ 25.7 meV'
  }),
  pc('mu0', '真空磁导率', 'μ₀', 1.25663706212e-6, 'N·A⁻²', {
    uncertainty: 1.9e-16,
    aliases: ['磁常数', 'vacuum permeability', 'magnetic constant']
  }),
  pc('eps0', '真空电容率', 'ε₀', 8.8541878128e-12, 'F·m⁻¹', {
    uncertainty: 1.3e-21,
    aliases: ['真空介电常数', 'electric constant', 'vacuum permittivity']
  }),
  pc('z0', '真空阻抗', 'Z₀', 376.730313668, 'Ω', {
    uncertainty: 5.7e-8,
    aliases: ['impedance of vacuum', '波阻抗']
  }),
  pc('coulomb-k', '库仑常量', 'k', 8.9875517923e9, 'N·m²·C⁻²', {
    uncertainty: 1.4e-1,
    aliases: ['静电力常量', 'coulomb constant', '1/4πε0'],
    note: 'k = 1 / (4πε₀)，点电荷 F = kq₁q₂/r²'
  }),
  pc('gravitational', '万有引力常量', 'G', 6.6743e-11, 'm³·kg⁻¹·s⁻²', {
    uncertainty: 1.5e-15,
    aliases: ['引力常量', 'gravitational constant', 'big g']
  }),
  pc('standard-gravity', '标准重力加速度', 'gₙ', 9.80665, 'm·s⁻²', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['重力加速度', 'g', 'standard gravity'],
    note: '纬度 45° 海平面，各地实测约 9.78–9.83'
  }),
  pc('atm', '标准大气压', 'atm', 101325, 'Pa', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['大气压', 'atmosphere', '101325']
  }),
  pc('standard-temp', '标准温度', 'T₀', 273.15, 'K', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['273.15', '冰点', 'standard temperature']
  }),
  pc('electron-mass', '电子质量', 'mₑ', 9.1093837015e-31, 'kg', {
    uncertainty: 2.8e-40,
    aliases: ['electron mass', '电子静止质量']
  }),
  pc('proton-mass', '质子质量', 'mₚ', 1.67262192369e-27, 'kg', {
    uncertainty: 5.1e-37,
    aliases: ['proton mass']
  }),
  pc('neutron-mass', '中子质量', 'mₙ', 1.67492749804e-27, 'kg', {
    uncertainty: 9.5e-37,
    aliases: ['neutron mass']
  }),
  pc('muon-mass', '缪子质量', 'm_μ', 1.883531627e-28, 'kg', {
    uncertainty: 4.2e-36,
    aliases: ['muon mass', 'μ子质量']
  }),
  pc('deuteron-mass', '氘核质量', 'm_d', 3.3435837724e-27, 'kg', {
    uncertainty: 1.0e-36,
    aliases: ['deuteron mass']
  }),
  pc('alpha-mass', 'α 粒子质量', 'm_α', 6.6446573357e-27, 'kg', {
    uncertainty: 2.0e-36,
    aliases: ['alpha particle mass', '氦核质量']
  }),
  pc('atomic-mass', '原子质量常量', 'u', 1.6605390666e-27, 'kg', {
    uncertainty: 5.0e-37,
    aliases: ['atomic mass constant', 'amu', '道尔顿'],
    note: '¹²C 原子质量的 1/12，1 u = 931.494 MeV/c²'
  }),
  pc('electron-energy', '电子静止能量', 'mₑc²', 0.51099895000, 'MeV', {
    uncertainty: 1.5e-10,
    aliases: ['electron rest energy', '电子伏质量']
  }),
  pc('proton-energy', '质子静止能量', 'mₚc²', 938.27208816, 'MeV', {
    uncertainty: 2.9e-7,
    aliases: ['proton rest energy']
  }),
  pc('fine-structure', '精细结构常数', 'α', 7.2973525693e-3, '', {
    uncertainty: 1.1e-12,
    aliases: ['fine structure constant', '1/137'],
    note: 'α ≈ 1/137.036，无量纲'
  }),
  pc('rydberg', '里德伯常量', 'R∞', 10973731.56816, 'm⁻¹', {
    uncertainty: 2.1e-5,
    aliases: ['rydberg constant', '氢光谱常量'],
    note: '氢原子光谱 1/λ = R∞(1/n₁² − 1/n₂²)'
  }),
  pc('bohr-radius', '玻尔半径', 'a₀', 5.29177210903e-11, 'm', {
    uncertainty: 8.0e-21,
    aliases: ['bohr radius', '氢原子半径']
  }),
  pc('bohr-magneton', '玻尔磁子', 'μ_B', 9.2740100783e-24, 'J·T⁻¹', {
    uncertainty: 2.8e-33,
    aliases: ['bohr magneton']
  }),
  pc('nuclear-magneton', '核磁子', 'μ_N', 5.0507837461e-27, 'J·T⁻¹', {
    uncertainty: 1.5e-36,
    aliases: ['nuclear magneton']
  }),
  pc('electron-radius', '经典电子半径', 'rₑ', 2.8179403262e-15, 'm', {
    uncertainty: 1.3e-24,
    aliases: ['classical electron radius']
  }),
  pc('compton', '康普顿波长', 'λ_C', 2.42631023867e-12, 'm', {
    uncertainty: 7.3e-22,
    aliases: ['compton wavelength']
  }),
  pc('electron-g', '电子 g 因子', 'gₑ', 2.00231930436256, '', {
    uncertainty: 3.5e-13,
    aliases: ['electron g factor', '朗德因子'],
    note: '狄拉克理论给出 2，偏差来自量子电动力学'
  }),
  pc('proton-gyro', '质子磁旋比', 'γ_p', 2.6752218744e8, 's⁻¹·T⁻¹', {
    uncertainty: 1.1e-1,
    aliases: ['proton gyromagnetic ratio', '核磁共振']
  }),
  pc('hartree', '哈特里能量', 'E_h', 4.3597447222071e-18, 'J', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['hartree energy', '原子单位能量'],
    note: '1 E_h ≈ 27.211 eV'
  }),
  pc('flux-quantum', '磁通量子', 'Φ₀', 2.067833848e-15, 'Wb', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['magnetic flux quantum', '超导磁通']
  }),
  pc('conductance-quantum', '电导量子', 'G₀', 7.748091729e-5, 'S', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['conductance quantum', '量子霍尔']
  }),
  pc('von-klitzing', '冯·克利青常量', 'R_K', 25812.80745, 'Ω', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['von klitzing constant', '量子霍尔电阻']
  }),
  pc('josephson', '约瑟夫森常量', 'K_J', 4.835978484e14, 'Hz·V⁻¹', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['josephson constant']
  }),
  pc('stefan', '斯特藩-玻尔兹曼常量', 'σ', 5.670374419e-8, 'W·m⁻²·K⁻⁴', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['stefan boltzmann constant', '黑体辐射'],
    note: 'M = σT⁴'
  }),
  pc('wien', '维恩位移常量', 'b', 2.897771955e-3, 'm·K', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['wien displacement constant', '峰值波长'],
    note: 'λ_max T = b'
  }),
  pc('first-radiation', '第一辐射常量', 'c₁', 3.741771852e-16, 'W·m²', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['first radiation constant']
  }),
  pc('second-radiation', '第二辐射常量', 'c₂', 1.438776877e-2, 'm·K', {
    exact: true,
    source: SI_DEFINED,
    aliases: ['second radiation constant']
  }),
  pc('thomson', '汤姆孙截面', 'σₑ', 6.6524587321e-29, 'm²', {
    uncertainty: 6.0e-38,
    aliases: ['thomson cross section']
  })
]

const CHEMISTRY: LibConstant[] = [
  pc('avogadro', '阿伏伽德罗常量', 'N_A', 6.02214076e23, 'mol⁻¹', {
    exact: true,
    source: SI_DEFINED,
    category: '化学',
    aliases: ['avogadro constant', '阿伏加德罗常数', '6.02e23'],
    note: '1 mol 物质含有的粒子数'
  }),
  pc('gas-constant', '摩尔气体常量', 'R', 8.314462618, 'J·mol⁻¹·K⁻¹', {
    exact: true,
    source: SI_DEFINED,
    category: '化学',
    aliases: ['gas constant', '普适气体常量', '理想气体常量'],
    note: 'pV = nRT'
  }),
  pc('faraday', '法拉第常量', 'F', 96485.33212, 'C·mol⁻¹', {
    exact: true,
    source: SI_DEFINED,
    category: '化学',
    aliases: ['faraday constant', '电解'],
    note: '1 mol 电子所带电量，F = N_A·e'
  }),
  pc('molar-volume', '气体摩尔体积', 'V_m', 22.41396954, 'L·mol⁻¹', {
    exact: true,
    source: '理想气体，273.15 K、101.325 kPa',
    category: '化学',
    aliases: ['molar volume', '22.4', '标准状况'],
    note: '常温 298.15 K 下约 24.79 L·mol⁻¹'
  }),
  pc('water-mass', '水的摩尔质量', 'M(H₂O)', 18.01528, 'g·mol⁻¹', {
    source: 'IUPAC 2021',
    category: '化学',
    aliases: ['molar mass of water', '水']
  }),
  pc('kw', '水的离子积（25 ℃）', 'K_w', 1.0e-14, '', {
    source: '常用值',
    category: '化学',
    aliases: ['kw', '离子积', 'pH'],
    note: 'K_w = [H⁺][OH⁻]，随温度变化'
  }),
  pc('molar-h2so4', '硫酸摩尔质量', 'M(H₂SO₄)', 98.072, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['sulfuric acid', '硫酸']
  }),
  pc('molar-naoh', '氢氧化钠摩尔质量', 'M(NaOH)', 39.997, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['sodium hydroxide', '烧碱', '氢氧化钠']
  }),
  pc('molar-nacl', '氯化钠摩尔质量', 'M(NaCl)', 58.44, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['sodium chloride', '食盐', '氯化钠']
  }),
  pc('molar-kmno4', '高锰酸钾摩尔质量', 'M(KMnO₄)', 158.032, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['potassium permanganate', '高锰酸钾']
  }),
  pc('molar-cuso4', '硫酸铜摩尔质量', 'M(CuSO₄)', 159.602, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['copper sulfate', '硫酸铜']
  }),
  pc('molar-cuso4-5h2o', '五水硫酸铜摩尔质量', 'M(CuSO₄·5H₂O)', 249.678, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['胆矾', '蓝矾', 'copper sulfate pentahydrate']
  }),
  pc('molar-glucose', '葡萄糖摩尔质量', 'M(C₆H₁₂O₆)', 180.156, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['glucose', '葡萄糖']
  }),
  pc('molar-ethanol', '乙醇摩尔质量', 'M(C₂H₅OH)', 46.069, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['ethanol', '酒精', '乙醇']
  }),
  pc('molar-acetic', '乙酸摩尔质量', 'M(CH₃COOH)', 60.052, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['acetic acid', '醋酸', '乙酸']
  }),
  pc('molar-caco3', '碳酸钙摩尔质量', 'M(CaCO₃)', 100.086, 'g·mol⁻¹', {
    source: 'IUPAC 2021', category: '化学', aliases: ['calcium carbonate', '碳酸钙', '石灰石']
  }),
  pc('molar-air', '空气平均摩尔质量', 'M(air)', 28.97, 'g·mol⁻¹', {
    source: '常用值', category: '化学', aliases: ['air', '空气'],
    note: '随湿度与成分略有变化，常用 28.96–28.97'
  })
]

const MATHEMATICS: LibConstant[] = [
  pc('pi', '圆周率', 'π', 3.141592653589793, '', {
    category: '数学', source: '数学常数',
    aliases: ['pi', '圆周率', '3.14159'],
    note: '圆周长与直径之比'
  }),
  pc('e', '自然常数', 'e', 2.718281828459045, '', {
    category: '数学', source: '数学常数',
    aliases: ['自然对数底', 'euler number', '2.71828']
  }),
  pc('golden', '黄金分割比', 'φ', 1.618033988749895, '', {
    category: '数学', source: '数学常数',
    aliases: ['golden ratio', '黄金比', '(1+√5)/2']
  }),
  pc('euler-gamma', '欧拉-马歇罗尼常数', 'γ', 0.5772156649015329, '', {
    category: '数学', source: '数学常数',
    aliases: ['euler mascheroni constant', '欧拉常数']
  }),
  pc('ln2', '2 的自然对数', 'ln 2', 0.6931471805599453, '', {
    category: '数学', source: '数学常数',
    aliases: ['ln2', '半衰期']
  }),
  pc('ln10', '10 的自然对数', 'ln 10', 2.302585092994046, '', {
    category: '数学', source: '数学常数', aliases: ['ln10', 'log 换算']
  }),
  pc('sqrt2', '2 的平方根', '√2', 1.4142135623730951, '', {
    category: '数学', source: '数学常数', aliases: ['sqrt2', '根号2']
  }),
  pc('sqrt3', '3 的平方根', '√3', 1.7320508075688772, '', {
    category: '数学', source: '数学常数', aliases: ['sqrt3', '根号3']
  }),
  pc('rad-in-deg', '1 弧度对应的角度', '1 rad', 57.29577951308232, '°', {
    category: '数学', source: '换算关系',
    aliases: ['rad to deg', '弧度转角度', '180/π']
  }),
  pc('deg-in-rad', '1 角度对应的弧度', '1°', 0.017453292519943295, 'rad', {
    category: '数学', source: '换算关系',
    aliases: ['deg to rad', '角度转弧度', 'π/180']
  })
]

const ASTRONOMY: LibConstant[] = [
  pc('au', '天文单位', 'au', 1.495978707e11, 'm', {
    exact: true,
    source: 'IAU 2012 定义值',
    category: '天文地球',
    aliases: ['astronomical unit', '日地距离', 'AU']
  }),
  pc('light-year', '光年', 'ly', 9.4607304725808e15, 'm', {
    exact: true,
    source: 'IAU 定义值',
    category: '天文地球',
    aliases: ['light year', 'ly'],
    note: '光在真空中一年走过的距离'
  }),
  pc('parsec', '秒差距', 'pc', 3.0856775814913673e16, 'm', {
    exact: true,
    source: 'IAU 2015 定义值',
    category: '天文地球',
    aliases: ['parsec', '视差'],
    note: '1 pc ≈ 3.26 ly'
  }),
  pc('solar-mass', '太阳质量', 'M_☉', 1.98847e30, 'kg', {
    uncertainty: 7e25,
    category: '天文地球', source: 'IAU 名义值',
    aliases: ['solar mass', '太阳']
  }),
  pc('earth-mass', '地球质量', 'M_⊕', 5.9722e24, 'kg', {
    uncertainty: 6e20,
    category: '天文地球', source: 'IAU 名义值',
    aliases: ['earth mass', '地球']
  }),
  pc('earth-radius', '地球平均半径', 'R_⊕', 6.371e6, 'm', {
    category: '天文地球', source: 'IUGG 平均半径',
    aliases: ['earth radius', '地球半径'],
    note: '赤道半径 6.3781×10⁶ m，极半径 6.3568×10⁶ m'
  }),
  pc('moon-mass', '月球质量', 'M_☾', 7.342e22, 'kg', {
    category: '天文地球', source: 'IAU 名义值',
    aliases: ['moon mass', '月球']
  }),
  pc('solar-constant', '太阳常数', 'S', 1361, 'W·m⁻²', {
    uncertainty: 1,
    category: '天文地球', source: 'WMO 2015',
    aliases: ['solar constant', '太阳辐射']
  })
]

/** 元素条目：由元素表生成，值即相对原子质量 */
const ELEMENT_CONSTANTS: LibConstant[] = ELEMENTS.map((element) => ({
  id: `element-${element.symbol}`,
  name: elementLabel(element),
  nameEn: element.nameEn,
  elementZ: element.z,
  radioactive: Boolean(element.massNumber),
  symbol: element.symbol,
  value: element.weight,
  unit: '',
  category: '元素',
  source: element.massNumber ? '最长寿命同位素质量数' : 'IUPAC 2021',
  aliases: [element.nameEn, element.symbol, `${element.z}号元素`, `${element.z}号`],
  note: `原子序数 ${element.z} · 相对原子质量 Aᵣ${
    element.massNumber ? '（放射性元素，取质量数）' : ''
  }`
}))

export const LIB_CONSTANTS: LibConstant[] = [
  ...PHYSICAL,
  ...CHEMISTRY,
  ...MATHEMATICS,
  ...ASTRONOMY,
  ...ELEMENT_CONSTANTS
]

/* ------------------------------- 数值格式化 ------------------------------- */
const SUPERSCRIPT: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '-': '⁻',
  '+': '⁺'
}

const THIN = '\u2009'

function toSuperscript(text: string): string {
  return text
    .split('')
    .map((char) => SUPERSCRIPT[char] ?? char)
    .join('')
}

/** 整数部分从右往左每 3 位加一个细空格：101 325 */
function groupInteger(text: string): string {
  return text.replace(/\B(?=(\d{3})+(?!\d))/g, THIN)
}

/** 小数部分从左往右每 3 位加一个细空格：997 924 58 */
function groupFraction(text: string): string {
  return text.replace(/(\d{3})(?=\d)/g, `$1${THIN}`)
}

function stripTrailingZeros(text: string): string {
  if (!text.includes('.')) return text
  return text.replace(/0+$/, '').replace(/\.$/, '')
}

export interface FormattedValue {
  /** 展示用：2.997 924 58 × 10⁸ */
  display: string
  /** 复制用：2.99792458e8，可直接粘回计算器 */
  plain: string
}

/**
 * 常量数值格式化。
 *
 * 有效位数取 15 位（双精度能可靠表达的上限），再去掉尾随零，
 * 这样 CODATA 给的 4.359 744 722 207 1×10⁻¹⁸ 能原样显示，55.845 也不会变成 55.8450000000000。
 */
export function formatValueNumber(value: number, digits = 15): FormattedValue {
  if (!Number.isFinite(value)) return { display: '—', plain: '' }
  if (value === 0) return { display: '0', plain: '0' }

  const exponent = Math.floor(Math.log10(Math.abs(value)))
  // |x| ≥ 10⁶ 或 < 10⁻³ 时改用科学计数法，符合实验报告的书写习惯
  const scientific = exponent >= 6 || exponent <= -4

  if (scientific) {
    const [mantissaRaw, exponentRaw] = value.toExponential(Math.max(1, digits - 1)).split('e')
    const mantissa = groupFraction(stripTrailingZeros(mantissaRaw))
    return {
      display: `${mantissa} × 10${toSuperscript(String(Number(exponentRaw)))}`,
      plain: String(value)
    }
  }

  const fixed = stripTrailingZeros(value.toPrecision(digits))
  const [integer, fraction] = fixed.split('.')
  return {
    display: groupInteger(integer) + (fraction ? `.${groupFraction(fraction)}` : ''),
    plain: String(value)
  }
}

/** 不确定度按 2 位有效数字显示，与 CODATA 括号写法一致 */
export function formatUncertainty(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return ''
  if (value === 0) return '0'
  return formatValueNumber(Number(value.toPrecision(2))).display
}

/* --------------------------------- 检索 --------------------------------- */
export interface SearchableConstant {
  id: string
  name: string
  symbol?: string
  aliases?: string[]
  note?: string
  /** 仅用于展示，不参与检索评分：按数值检索噪声太大（如 26 会命中所有含 26 的数字） */
  value?: number
}

export interface SearchHit<T> {
  item: T
  /** 越大越靠前；0 表示空查询（按原顺序展示） */
  score: number
}

const SYMBOL_WEIGHT = 110
const NAME_EXACT = 130

/**
 * 常量检索。
 *
 * 评分只做「够用」的几档：全等 > 符号/别名全等 > 前缀 > 包含 > 备注包含，
 * 不做编辑距离之类的模糊匹配——查常量时用户心里有明确的名字，噪声越小越好。
 */
export function searchConstants<T extends SearchableConstant>(
  query: string,
  items: readonly T[]
): SearchHit<T>[] {
  const raw = query.trim()
  if (!raw) return items.map((item) => ({ item, score: 0 }))

  const lower = raw.toLowerCase()
  const compact = lower.replace(/\s+/g, '')

  const hits: SearchHit<T>[] = []

  for (const item of items) {
    const name = item.name.toLowerCase()
    const symbol = (item.symbol ?? '').toLowerCase().replace(/\s+/g, '')
    const aliases = (item.aliases ?? []).map((alias) => alias.toLowerCase())
    let score = 0

    if (name === lower) score = NAME_EXACT
    else if (symbol && (symbol === compact || symbol === lower)) score = SYMBOL_WEIGHT
    else if (aliases.some((alias) => alias === compact || alias === lower)) score = 100
    else if (name.startsWith(lower)) score = 90
    else if (symbol && symbol.startsWith(compact)) score = 85
    else if (aliases.some((alias) => alias.startsWith(compact))) score = 80
    else if (name.includes(lower)) score = 70
    else if (symbol && symbol.includes(compact) && compact.length >= 2) score = 65
    else if (aliases.some((alias) => alias.includes(compact) && compact.length >= 2)) score = 60
    else if (item.note && item.note.toLowerCase().includes(lower)) score = 30
    else if (
      // 记得数值开头几位时也能查：只有带至少两位小数的写法才参与，避免「26」命中一大堆
      /^\d+\.\d{2,}$/.test(compact) &&
      item.value !== undefined &&
      formatValueNumber(item.value).display.replace(/[\s\u2009]/g, '').startsWith(compact)
    ) {
      score = 25
    }

    if (score > 0) hits.push({ item, score })
  }

  return hits.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return a.item.name.length - b.item.name.length
  })
}

/* ---------------------- 中文物质名 → PubChem 英文名 ---------------------- */
/**
 * PubChem 只认英文名，把实验里常见的物质中文名映射过去，
 * 这样「硫酸」「硫酸铜」也能联网查到分子量与分子式。
 */
export const SUBSTANCE_ALIASES: Record<string, string> = {
  水: 'water',
  双氧水: 'hydrogen peroxide',
  过氧化氢: 'hydrogen peroxide',
  硫酸: 'sulfuric acid',
  盐酸: 'hydrochloric acid',
  硝酸: 'nitric acid',
  磷酸: 'phosphoric acid',
  醋酸: 'acetic acid',
  乙酸: 'acetic acid',
  乙醇: 'ethanol',
  酒精: 'ethanol',
  甲醇: 'methanol',
  丙酮: 'acetone',
  葡萄糖: 'glucose',
  蔗糖: 'sucrose',
  尿素: 'urea',
  甘油: 'glycerol',
  苯: 'benzene',
  甲苯: 'toluene',
  苯甲酸: 'benzoic acid',
  草酸: 'oxalic acid',
  氯化钠: 'sodium chloride',
  氯化钾: 'potassium chloride',
  氯化钙: 'calcium chloride',
  氯化镁: 'magnesium chloride',
  氢氧化钠: 'sodium hydroxide',
  氢氧化钾: 'potassium hydroxide',
  碳酸钠: 'sodium carbonate',
  碳酸氢钠: 'sodium bicarbonate',
  碳酸钙: 'calcium carbonate',
  硫酸铜: 'copper sulfate',
  五水硫酸铜: 'copper sulfate pentahydrate',
  硫酸亚铁: 'iron(II) sulfate',
  硫酸铝: 'aluminum sulfate',
  硫酸镁: 'magnesium sulfate',
  高锰酸钾: 'potassium permanganate',
  硝酸银: 'silver nitrate',
  硝酸钾: 'potassium nitrate',
  硫代硫酸钠: 'sodium thiosulfate',
  氨水: 'ammonia',
  甲烷: 'methane',
  二氧化碳: 'carbon dioxide',
  一氧化碳: 'carbon monoxide',
  二氧化锰: 'manganese dioxide',
  氧化铜: 'copper(II) oxide',
  三氧化二铁: 'iron(III) oxide',
  氧化铁: 'iron(III) oxide',
  邻苯二甲酸氢钾: 'potassium hydrogen phthalate',
  乙二胺四乙酸: 'edta',
  淀粉: 'starch'
}

/** 把查询词换成 PubChem 认识的英文名；已是英文或化学式就原样返回 */
export function toLookupTerm(query: string): string {
  const text = query.trim()
  if (!text) return ''
  const mapped = SUBSTANCE_ALIASES[text]
  if (mapped) return mapped
  // 去掉「的摩尔质量」「相对分子质量」这类后缀，方便直接粘贴题目里的说法
  const stripped = text
    .replace(/(的)?(相对分子质量|摩尔质量|分子量|相对原子质量|原子量|密度|是什么|多少)$/g, '')
    .trim()
  return (SUBSTANCE_ALIASES[stripped] ?? stripped) || text
}

/* --------------------------------- CSV --------------------------------- */
/**
 * 生成常量表 CSV（带 BOM，Excel 直接双击打开中文不乱码）。
 * 放在 shared 是为了能被纯函数测试覆盖——组件里拼字符串最容易漏掉引号转义。
 */
export function toCsvText(header: string[], rows: string[][]): string {
  const escape = (value: string): string => {
    const text = value ?? ''
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  return `\ufeff${[header, ...rows].map((cells) => cells.map(escape).join(',')).join('\r\n')}`
}

/* ---------------------------- 联网字段本地化 ---------------------------- */
/**
 * PubChem 返回的枚举值是英文（Solid / Transition metal / Ancient），
 * 直接摆进中文界面很突兀，这里做一层轻量翻译；认不出的原样显示，绝不隐藏信息。
 */
const FIELD_ZH: Record<string, Record<string, string>> = {
  standardState: {
    Solid: '固态',
    Liquid: '液态',
    Gas: '气态',
    Unknown: '未知'
  },
  groupBlock: {
    'Alkali metal': '碱金属',
    'Alkaline earth metal': '碱土金属',
    'Transition metal': '过渡金属',
    'Post-transition metal': '后过渡金属',
    Metalloid: '准金属',
    'Reactive nonmetal': '非金属',
    'Noble gas': '稀有气体',
    Lanthanide: '镧系元素',
    Actinide: '锕系元素',
    Unknown: '未知'
  },
  yearDiscovered: {
    Ancient: '古代'
  }
}

export function localizeElementField(field: string, value: string): string {
  return FIELD_ZH[field]?.[value] ?? value
}
