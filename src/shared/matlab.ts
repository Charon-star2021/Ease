/**
 * MATLAB / Simulink 模板与脚本约定（三端共享）。
 *
 * 约定比实现更重要：
 *   - 服务端在 run.m 开头注入 easyDataFile / easyOutDir 两个变量；
 *   - 脚本把图导出到 easyOutDir（PNG），把结果表写成 CSV；
 *   - 服务端回收 out/ 下的 PNG 与 CSV，界面负责展示与回插报告。
 * 模板只用基础 MATLAB + Simulink 的稳定接口，避免依赖工具箱。
 */

export type MatlabTemplateCategory = '数据处理' | '数学建模' | '物理仿真'

export interface MatlabTemplate {
  id: string
  name: string
  category: MatlabTemplateCategory
  description: string
  code: string
  /** 需要把数据记录库的列喂给脚本 */
  needsData?: boolean
  /** 需要 Simulink 许可证 */
  simulink?: boolean
  hint?: string
}

const FIT_LINEAR = `% 线性拟合 y = kx + b，并输出拟合图与结果表
if exist(easyDataFile, 'file') == 2
    raw = readmatrix(easyDataFile);
    x = raw(:, 1);
    y = raw(:, 2);
    ok = isfinite(x) & isfinite(y);
    x = x(ok); y = y(ok);
else
    x = (0:0.5:10)';
    y = 2.4 * x + 1.2 + 0.8 * randn(size(x));
    fprintf('No data supplied, using built-in demo data.\\n');
end

p = polyfit(x, y, 1);
yfit = polyval(p, x);
ssRes = sum((y - yfit).^2);
ssTot = sum((y - mean(y)).^2);
r2 = 1 - ssRes / ssTot;

fprintf('k = %.6g\\n', p(1));
fprintf('b = %.6g\\n', p(2));
fprintf('R^2 = %.6f\\n', r2);
fprintf('n = %d\\n', numel(x));

fig = figure('Visible', 'off', 'Color', 'w');
plot(x, y, 'o', 'MarkerSize', 5, 'MarkerEdgeColor', [0.16 0.39 0.70]);
hold on;
xf = linspace(min(x), max(x), 200);
plot(xf, polyval(p, xf), '-', 'LineWidth', 1.6, 'Color', [0.85 0.33 0.10]);
grid on;
xlabel('x'); ylabel('y');
title(sprintf('Linear fit: y = %.4g x %+.4g, R^2 = %.4f', p(1), p(2), r2));
easyreport_save_fig(fig, 'linear-fit', easyOutDir);
close(fig);

fid = fopen(fullfile(easyOutDir, 'fit-result.csv'), 'w', 'n', 'UTF-8');
fprintf(fid, 'parameter,value\\n');
fprintf(fid, 'k,%.8g\\nb,%.8g\\nR2,%.8g\\n', p(1), p(2), r2);
fclose(fid);`

const FIT_NONLINEAR = `% 非线性拟合 y = a*exp(-b*x) + c（fminsearch，无需工具箱）
if exist(easyDataFile, 'file') == 2
    raw = readmatrix(easyDataFile);
    x = raw(:, 1);
    y = raw(:, 2);
    ok = isfinite(x) & isfinite(y);
    x = x(ok); y = y(ok);
else
    x = (0:0.25:8)';
    y = 4.2 * exp(-0.7 * x) + 0.6 + 0.05 * randn(size(x));
    fprintf('No data supplied, using built-in demo data.\\n');
end

% 用 log(b) 参数化，保证衰减率 b 始终为正，避免拟合到「指数发散」分支
model = @(q, t) q(1) * exp(-exp(q(2)) * t) + q(3);
c0 = min(y);
level = max(y - c0, eps);
pb = polyfit(x, log(level), 1);
b0 = max(-pb(1), 1e-3);
a0 = max(exp(pb(2)), eps);
q0 = [a0, log(b0), c0];
opts = optimset('MaxFunEvals', 40000, 'MaxIter', 40000, ...
                'TolX', 1e-10, 'TolFun', 1e-10, 'Display', 'off');
q = fminsearch(@(v) sum((model(v, x) - y).^2), q0, opts);
p = [q(1), exp(q(2)), q(3)];
fitted = @(t) model(q, t);
yfit = fitted(x);
r2 = 1 - sum((y - yfit).^2) / sum((y - mean(y)).^2);

fprintf('a = %.6g\\nb = %.6g\\nc = %.6g\\nR^2 = %.6f\\n', p(1), p(2), p(3), r2);

fig = figure('Visible', 'off', 'Color', 'w');
plot(x, y, 'o', 'MarkerSize', 5, 'MarkerEdgeColor', [0.16 0.39 0.70]);
hold on;
xf = linspace(min(x), max(x), 300);
plot(xf, fitted(xf), '-', 'LineWidth', 1.6, 'Color', [0.85 0.33 0.10]);
grid on;
xlabel('x'); ylabel('y');
title(sprintf('y = %.4g exp(-%.4g x) + %.4g, R^2 = %.4f', p(1), p(2), p(3), r2));
easyreport_save_fig(fig, 'exp-fit', easyOutDir);
close(fig);

fid = fopen(fullfile(easyOutDir, 'fit-result.csv'), 'w', 'n', 'UTF-8');
fprintf(fid, 'parameter,value\\n');
fprintf(fid, 'a,%.8g\\nb,%.8g\\nc,%.8g\\nR2,%.8g\\n', p(1), p(2), p(3), r2);
fclose(fid);`

const ODE_DAMPED = `% 阻尼振动：m x'' + c x' + k x = 0（ode45）
m = 0.5; k = 20; c = 1.2;
rhs = @(t, s) [s(2); -(c / m) * s(2) - (k / m) * s(1)];
[t, s] = ode45(rhs, [0 12], [0.08; 0]);

omega0 = sqrt(k / m);
zeta = c / (2 * sqrt(k * m));
fprintf('omega0 = %.6g rad/s\\n', omega0);
fprintf('damping ratio = %.6g\\n', zeta);
fprintf('max |x| = %.6g m\\n', max(abs(s(:, 1))));

fig = figure('Visible', 'off', 'Color', 'w');
subplot(2, 1, 1);
plot(t, s(:, 1), 'LineWidth', 1.5, 'Color', [0.16 0.39 0.70]);
grid on; ylabel('x (m)');
title(sprintf('Damped oscillator (zeta = %.3f)', zeta));
subplot(2, 1, 2);
plot(t, s(:, 2), 'LineWidth', 1.5, 'Color', [0.85 0.33 0.10]);
grid on; xlabel('t (s)'); ylabel('v (m/s)');
easyreport_save_fig(fig, 'damped-oscillation', easyOutDir);
close(fig);

writematrix([t, s], fullfile(easyOutDir, 'oscillation.csv'));`

const MATRIX_SOLVE = `% 线性方程组、条件数与超定最小二乘
A = [2 -1 0; -1 2 -1; 0 -1 2];
b = [1; 0; 1];

x = A \\ b;
fprintf('A x = b\\n');
disp(x.');
fprintf('cond(A) = %.6g\\n', cond(A));
fprintf('residual norm = %.3e\\n', norm(A * x - b));

% 超定方程：最小二乘
Ao = [1 0; 1 1; 1 2; 1 3];
bo = [1.1; 2.9; 5.2; 6.8];
coef = Ao \\ bo;
fprintf('least squares: y = %.6g + %.6g t\\n', coef(1), coef(2));

fid = fopen(fullfile(easyOutDir, 'solution.csv'), 'w', 'n', 'UTF-8');
fprintf(fid, 'item,value\\n');
fprintf(fid, 'x1,%.8g\\nx2,%.8g\\nx3,%.8g\\n', x(1), x(2), x(3));
fprintf(fid, 'condA,%.8g\\nintercept,%.8g\\nslope,%.8g\\n', cond(A), coef(1), coef(2));
fclose(fid);

fig = figure('Visible', 'off', 'Color', 'w');
plot(Ao(:, 2), bo, 'o', 'MarkerSize', 6); hold on;
tt = linspace(-0.2, 3.2, 100);
plot(tt, coef(1) + coef(2) * tt, '-', 'LineWidth', 1.5);
grid on; xlabel('t'); ylabel('y');
title('Least squares fit');
easyreport_save_fig(fig, 'least-squares', easyOutDir);
close(fig);`

const INTERPOLATION = `% 插值与平滑：pchip 保形插值
if exist(easyDataFile, 'file') == 2
    raw = readmatrix(easyDataFile);
    x = raw(:, 1);
    y = raw(:, 2);
    ok = isfinite(x) & isfinite(y);
    x = x(ok); y = y(ok);
else
    x = (0:1:10)';
    y = sin(x / 2) + 0.1 * randn(size(x));
    fprintf('No data supplied, using built-in demo data.\\n');
end

[xs, idx] = sort(x);
ys = y(idx);
[xu, ia] = unique(xs);
yu = ys(ia);

xx = linspace(min(xu), max(xu), 400);
yy = interp1(xu, yu, xx, 'pchip');

fprintf('input points = %d\\n', numel(xu));
fprintf('output samples = %d\\n', numel(xx));

fig = figure('Visible', 'off', 'Color', 'w');
plot(xu, yu, 'o', 'MarkerSize', 5, 'MarkerEdgeColor', [0.16 0.39 0.70]);
hold on;
plot(xx, yy, '-', 'LineWidth', 1.5, 'Color', [0.20 0.60 0.35]);
grid on; xlabel('x'); ylabel('y');
legend('data', 'pchip', 'Location', 'best');
title('Interpolation (pchip)');
easyreport_save_fig(fig, 'interpolation', easyOutDir);
close(fig);

writematrix([xx(:), yy(:)], fullfile(easyOutDir, 'interpolation.csv'));`

const STATS = `% 统计量与 95% 置信区间
if exist(easyDataFile, 'file') == 2
    raw = readmatrix(easyDataFile);
    x = raw(:, 1);
    x = x(isfinite(x));
else
    x = 10 + 0.05 * randn(20, 1);
    fprintf('No data supplied, using built-in demo data.\\n');
end

n = numel(x);
m = mean(x);
s = std(x);
sem = s / sqrt(n);
try
    tcrit = tinv(0.975, n - 1);
catch
    tcrit = 1.96;
    fprintf('tinv unavailable, using 1.96.\\n');
end
ci = tcrit * sem;

fprintf('n = %d\\nmean = %.8g\\nstd = %.8g\\nSEM = %.8g\\n', n, m, s, sem);
fprintf('95%% CI = [%.8g, %.8g]\\n', m - ci, m + ci);

fig = figure('Visible', 'off', 'Color', 'w');
histogram(x, 'BinMethod', 'auto', 'FaceColor', [0.16 0.39 0.70]);
hold on;
yl = ylim;
plot([m m], yl, '-', 'LineWidth', 1.5, 'Color', [0.85 0.33 0.10]);
grid on; xlabel('value'); ylabel('count');
title(sprintf('mean = %.4g, std = %.4g', m, s));
easyreport_save_fig(fig, 'statistics', easyOutDir);
close(fig);

fid = fopen(fullfile(easyOutDir, 'statistics.csv'), 'w', 'n', 'UTF-8');
fprintf(fid, 'stat,value\\n');
fprintf(fid, 'n,%d\\nmean,%.8g\\nstd,%.8g\\nSEM,%.8g\\nCI95,%.8g\\n', n, m, s, sem, ci);
fclose(fid);`

const SIMULINK_RC = `% 一阶 RC 电路阶跃响应（Simulink 程序化建模）
% R = 2 kOhm, C = 10 uF -> tau = 0.02 s
mdl = 'easyreport_rc';
if bdIsLoaded(mdl)
    close_system(mdl, 0);
end
new_system(mdl);
add_block('simulink/Sources/Step', [mdl '/u'], ...
    'Position', [40 90 80 130], 'Time', '0', 'Before', '0', 'After', '1');
add_block('simulink/Continuous/Transfer Fcn', [mdl '/H'], ...
    'Position', [140 80 240 140], 'Numerator', '[1]', 'Denominator', '[0.02 1]');
add_block('simulink/Sinks/To Workspace', [mdl '/y'], ...
    'Position', [300 90 380 130], 'VariableName', 'simout', ...
    'SaveFormat', 'Structure With Time');
add_line(mdl, 'u/1', 'H/1');
add_line(mdl, 'H/1', 'y/1');
set_param(mdl, 'StopTime', '0.2', 'Solver', 'ode45');

out = sim(mdl);
if isa(out, 'Simulink.SimulationOutput')
    so = out.get('simout');
else
    so = out;
end
if isa(so, 'timeseries')
    t = so.Time;
    y = squeeze(so.Data);
elseif isstruct(so) && isfield(so, 'time')
    t = so.time;
    y = squeeze(so.signals.values);
else
    y = squeeze(so);
    t = (0:numel(y) - 1)';
end

tau = 0.02;
fprintf('tau = %.4g s\\n', tau);
fprintf('y(0.02 s) = %.6g (theory %.6g)\\n', interp1(t, y, tau), 1 - exp(-1));

fig = figure('Visible', 'off', 'Color', 'w');
plot(t, y, 'LineWidth', 1.8, 'Color', [0.16 0.39 0.70]); hold on;
plot(t, 1 - exp(-t / tau), '--', 'LineWidth', 1.2, 'Color', [0.85 0.33 0.10]);
grid on; xlabel('t (s)'); ylabel('u_C (V)');
legend('Simulink', 'analytic', 'Location', 'southeast');
title('RC step response');
easyreport_save_fig(fig, 'simulink-rc', easyOutDir);
close(fig);

writematrix([t, y], fullfile(easyOutDir, 'rc-response.csv'));
close_system(mdl, 0);`

const SIMULINK_SPRING = `% 弹簧-质量-阻尼系统阶跃响应（Simulink）
% m = 1 kg, c = 0.6 N*s/m, k = 4 N/m
mdl = 'easyreport_spring';
if bdIsLoaded(mdl)
    close_system(mdl, 0);
end
new_system(mdl);
add_block('simulink/Sources/Step', [mdl '/F'], ...
    'Position', [40 90 80 130], 'Time', '0', 'Before', '0', 'After', '1');
add_block('simulink/Continuous/Transfer Fcn', [mdl '/G'], ...
    'Position', [140 80 250 140], 'Numerator', '[1]', 'Denominator', '[1 0.6 4]');
add_block('simulink/Sinks/To Workspace', [mdl '/x'], ...
    'Position', [310 90 390 130], 'VariableName', 'simout', ...
    'SaveFormat', 'Structure With Time');
add_line(mdl, 'F/1', 'G/1');
add_line(mdl, 'G/1', 'x/1');
set_param(mdl, 'StopTime', '8', 'Solver', 'ode45');

out = sim(mdl);
if isa(out, 'Simulink.SimulationOutput')
    so = out.get('simout');
else
    so = out;
end
if isa(so, 'timeseries')
    t = so.Time;
    y = squeeze(so.Data);
elseif isstruct(so) && isfield(so, 'time')
    t = so.time;
    y = squeeze(so.signals.values);
else
    y = squeeze(so);
    t = (0:numel(y) - 1)';
end

yss = y(end);
overshoot = (max(y) - yss) / yss * 100;
zeta = 0.6 / (2 * sqrt(1 * 4));
fprintf('steady state = %.6g m\\n', yss);
fprintf('overshoot = %.4g %%\\n', overshoot);
fprintf('damping ratio = %.4g\\n', zeta);

fig = figure('Visible', 'off', 'Color', 'w');
plot(t, y, 'LineWidth', 1.8, 'Color', [0.16 0.39 0.70]);
grid on; xlabel('t (s)'); ylabel('x (m)');
title(sprintf('Spring-mass-damper, overshoot = %.1f %%', overshoot));
easyreport_save_fig(fig, 'simulink-spring', easyOutDir);
close(fig);

writematrix([t, y], fullfile(easyOutDir, 'spring-response.csv'));
close_system(mdl, 0);`

const SIMULINK_PENDULUM = `% 单摆非线性仿真（Simulink 程序化建模）
% theta'' = -(g/L) sin(theta), L = 1 m, theta0 = 0.4 rad
mdl = 'easyreport_pendulum';
if bdIsLoaded(mdl)
    close_system(mdl, 0);
end
new_system(mdl);
add_block('simulink/Continuous/Integrator', [mdl '/Int2'], ...
    'Position', [80 90 110 130], 'InitialCondition', '0.4');
add_block('simulink/Math Operations/Trigonometric Function', [mdl '/sin'], ...
    'Position', [150 95 190 125], 'Operator', 'sin');
add_block('simulink/Math Operations/Gain', [mdl '/gL'], ...
    'Position', [220 95 260 125], 'Gain', '-9.81/1.0');
add_block('simulink/Continuous/Integrator', [mdl '/Int1'], ...
    'Position', [290 90 320 130], 'InitialCondition', '0');
add_block('simulink/Sinks/To Workspace', [mdl '/th'], ...
    'Position', [350 90 430 130], 'VariableName', 'simout', ...
    'SaveFormat', 'Structure With Time');
add_line(mdl, 'Int2/1', 'sin/1');
add_line(mdl, 'sin/1', 'gL/1');
add_line(mdl, 'gL/1', 'Int1/1');
add_line(mdl, 'Int1/1', 'Int2/1');
add_line(mdl, 'Int2/1', 'th/1');
set_param(mdl, 'StopTime', '10', 'Solver', 'ode45', 'MaxStep', '0.02');

out = sim(mdl);
if isa(out, 'Simulink.SimulationOutput')
    so = out.get('simout');
else
    so = out;
end
if isa(so, 'timeseries')
    t = so.Time;
    y = squeeze(so.Data);
elseif isstruct(so) && isfield(so, 'time')
    t = so.time;
    y = squeeze(so.signals.values);
else
    y = squeeze(so);
    t = (0:numel(y) - 1)';
end

period = 2 * pi * sqrt(1 / 9.81);
fprintf('small-angle period = %.6g s\\n', period);
fprintf('theta max = %.6g rad\\n', max(y));

fig = figure('Visible', 'off', 'Color', 'w');
plot(t, y, 'LineWidth', 1.6, 'Color', [0.16 0.39 0.70]); hold on;
plot(t, 0.4 * cos(2 * pi * t / period), '--', 'LineWidth', 1.2, 'Color', [0.85 0.33 0.10]);
grid on; xlabel('t (s)'); ylabel('theta (rad)');
legend('Simulink (nonlinear)', 'small-angle', 'Location', 'best');
title('Pendulum');
easyreport_save_fig(fig, 'simulink-pendulum', easyOutDir);
close(fig);

writematrix([t, y], fullfile(easyOutDir, 'pendulum.csv'));
close_system(mdl, 0);`

const BLANK = `% 空白脚本：在下面写自己的 MATLAB 代码
% 可用变量：
%   easyDataFile  注入数据的 CSV 路径（没有数据时为空字符串）
%   easyOutDir    输出目录，把图片与结果表写到这里
% 保存图片：easyreport_save_fig(gcf, 'my-plot', easyOutDir)

disp('Hello from MATLAB');
fprintf('MATLAB version: %s\\n', version);`

export const MATLAB_TEMPLATES: MatlabTemplate[] = [
  {
    id: 'fit-linear',
    name: '线性拟合与作图',
    category: '数据处理',
    description: 'polyfit 求斜率截距、R²，导出拟合图与参数表',
    needsData: true,
    code: FIT_LINEAR,
    hint: '数据取前两列作为 x、y；没有注入时用脚本里写的数组。'
  },
  {
    id: 'fit-nonlinear',
    name: '非线性拟合',
    category: '数据处理',
    description: 'fminsearch 拟合指数衰减模型，不依赖曲线拟合工具箱',
    needsData: true,
    code: FIT_NONLINEAR
  },
  {
    id: 'stats',
    name: '统计与置信区间',
    category: '数据处理',
    description: '均值、标准差、标准误差与 95% 置信区间，附直方图',
    needsData: true,
    code: STATS
  },
  {
    id: 'interpolation',
    name: '插值与平滑',
    category: '数据处理',
    description: 'pchip 保形插值，输出插值曲线与数据表',
    needsData: true,
    code: INTERPOLATION
  },
  {
    id: 'ode-damped',
    name: '阻尼振动（ODE45）',
    category: '数学建模',
    description: '常微分方程数值解，输出位移/速度曲线与阻尼比',
    code: ODE_DAMPED
  },
  {
    id: 'matrix-solve',
    name: '线性方程组与最小二乘',
    category: '数学建模',
    description: '矩阵求解、条件数与超定方程最小二乘拟合',
    code: MATRIX_SOLVE
  },
  {
    id: 'simulink-rc',
    name: 'RC 电路阶跃响应',
    category: '物理仿真',
    description: '程序化搭建一阶 RC 电路模型，仿真并与解析解对比',
    simulink: true,
    code: SIMULINK_RC,
    hint: '需要安装 Simulink；模型在运行目录临时创建，不写入用户模型库。'
  },
  {
    id: 'simulink-spring',
    name: '弹簧-质量-阻尼系统',
    category: '物理仿真',
    description: '二阶系统阶跃响应，自动计算超调量与阻尼比',
    simulink: true,
    code: SIMULINK_SPRING
  },
  {
    id: 'simulink-pendulum',
    name: '单摆非线性仿真',
    category: '物理仿真',
    description: 'Simulink 搭建非线性单摆，与小角度近似对比',
    simulink: true,
    code: SIMULINK_PENDULUM
  },
  {
    id: 'blank',
    name: '空白脚本',
    category: '数学建模',
    description: '从零开始写 MATLAB 代码，可用注入数据与输出目录',
    code: BLANK
  }
]

export const MATLAB_TEMPLATE_GROUPS: MatlabTemplateCategory[] = ['数据处理', '数学建模', '物理仿真']

export function findMatlabTemplate(id: string): MatlabTemplate | undefined {
  return MATLAB_TEMPLATES.find((template) => template.id === id)
}

/**
 * 脚本跑挂之后的「自修复」提示词。
 *
 * 为什么要它：模型写 Simulink 脚本时最爱猜 sim 的输出形状（`out.theta(:,2)`），
 * 一猜错就整个运行白跑。把报错和脚本交回模型改一遍，比让用户去改代码现实得多。
 * 只修不解释：返回值直接就是能重跑的完整脚本。
 */
export const MATLAB_REPAIR_PROMPT = `你是 MATLAB / Simulink 脚本修错助手。用户给一段在本机 matlab -batch 里跑挂了的脚本和报错，
你只负责把它改到能跑通，不要换实验主题、不要改实验参数的意义。

只输出一个 JSON 对象，不要 Markdown 代码块、不要解释：
{"code":"改好的完整脚本","note":"一句话说明改了什么"}

要求：
- code 必须是**完整脚本**（能直接替换原文件重跑），不要只给改动片段、不要用省略号；
- 只改导致报错的部分，其余原样保留；
- 常见坑：
  · Simulink 取结果先 set_param(mdl,'SaveFormat','Array','SaveOutput','on')，再 out = sim(mdl)，
    此后 out.yout 每列一个输出口、out.tout 是时间列；不要对 SimulationOutput 直接索引；
  · To Workspace 块同样用 'SaveFormat','Array'；
  · 拿不准数组形状就先 fprintf('size=%s\\n', mat2str(size(x)))，宁可多打一行也别猜索引；
  · 不要 open_system、不要 input / pause、不要死循环——-batch 没有界面；
- 要出表：writetable(T, fullfile(easyOutDir,'result.csv'))；
- 要出图：figure + plot 即可，运行结束会自动导出；
- 关键结果用 fprintf('名字 = 值\\n', ...) 打出来。`
