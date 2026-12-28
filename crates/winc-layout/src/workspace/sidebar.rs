//! 侧栏顶上的几何：文件树工具栏、折叠工具、视图切换的分段按钮、红绿灯让出的位置。

use super::*;
use winc_i18n::t;

/// 文件树工具栏上的按钮。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TreeTool {
    /// 新建文件。
    NewFile,
    /// 新建目录。
    NewFolder,
    /// 刷新目录。
    Refresh,
    /// 折叠所有目录。
    CollapseAll,
    /// 在文件树中定位当前文件。
    Locate,
}

impl TreeTool {
    /// 全部工具，顺序与工具栏从左到右的顺序一致。
    pub const ALL: [TreeTool; 5] = [
        TreeTool::NewFile,
        TreeTool::NewFolder,
        TreeTool::Refresh,
        TreeTool::CollapseAll,
        TreeTool::Locate,
    ];

    /// 返回悬停提示文字。
    pub fn label(self) -> &'static str {
        match self {
            TreeTool::NewFile => t!("workspace-tree-tool-new-file"),
            TreeTool::NewFolder => t!("workspace-tree-tool-new-folder"),
            TreeTool::Refresh => t!("workspace-tree-tool-refresh"),
            TreeTool::CollapseAll => t!("workspace-tree-tool-collapse-all"),
            TreeTool::Locate => t!("workspace-tree-tool-locate"),
        }
    }
}

/// 项目名（含箭头）所占宽度的下限（逻辑像素）：侧栏最窄时仍要露出名字的开头和折叠箭头，
/// 工具栏不占用这部分宽度。
pub const TREE_NAME_MIN: f32 = 48.0;

/// 返回文件树工具栏的按钮布局：位于项目名所在行的右端，从左到右依次是新建文件、新建目录、刷新、
/// 全部折叠、定位，最右端固定为「⋯」菜单按钮（含视图开关及收起的工具）。
///
/// 放不下时从右向左收起：留下的按钮仍然显示，收起的按钮移入「⋯」菜单。`name_right` 是项目名
/// 和箭头的右边界，工具栏不会越过该边界。
pub fn tree_tools(header: Rect, name_right: f32) -> (Vec<(Rect, TreeTool)>, Option<Rect>) {
    let right = header.right() - 8.0;
    let room = ((right - name_right) / BUTTON_SMALL).floor().max(0.0) as usize;
    let all = TreeTool::ALL.len();
    let button = |i, count| toolbar_button(header, right, i, count);

    if room == 0 {
        return (Vec::new(), None);
    }

    // 最右侧一格始终留给「⋯」，其余各格按顺序留给最靠前的按钮。
    let kept = (room - 1).min(all);
    let total = kept + 1;
    let buttons = (0..kept)
        .map(|i| (button(i, total), TreeTool::ALL[i]))
        .collect();
    (buttons, Some(button(kept, total)))
}

/// 返回收起动画途中文件树工具栏的绘制位置：`shown` 是各工具（按 [`TreeTool::ALL`] 的顺序）
/// 显示出来的程度，`more` 是「⋯」按钮的，0 表示收起，1 表示完全显示。
///
/// 从右往左排：「⋯」固定在最右一格，每个工具按自身程度占用对应格数。正在收起的工具向右滑到右侧相邻
/// 的按钮上（最终叠进「⋯」），左边的按钮跟着右移补上空位；程度都是 0 或 1 时与
/// `TreeState::tools` 的结果相同。返回显示程度大于 0 的工具（从左到右）及其程度，以及「⋯」按钮。
pub fn folding_tools(
    header: Rect,
    shown: &[f32; TreeTool::ALL.len()],
    more: f32,
) -> (Vec<(Rect, TreeTool, f32)>, Option<Rect>) {
    let right = header.right() - 8.0;
    let step = BUTTON_SMALL;
    let y = header.y + (header.h - BUTTON_SMALL) / 2.0;

    let mut cursor = right - more * step;
    let mut tools = Vec::new();
    for (i, &tool) in TreeTool::ALL.iter().enumerate().rev() {
        if shown[i] <= 0.0 {
            continue;
        }
        cursor -= shown[i] * step;
        let rect = Rect::new(cursor, y, BUTTON_SMALL, BUTTON_SMALL);
        tools.push((rect, tool, shown[i]));
    }
    tools.reverse();

    let more = (more > 0.0).then(|| toolbar_button(header, right, 0, 1));
    (tools, more)
}

/// 返回右对齐于 `right` 的一排 `count` 个工具栏按钮中第 `i` 个（从 0 起）的位置，在 `bar`
/// 内垂直居中，间距与 Git 侧栏工具栏保持一致（相邻紧排，每格 `BUTTON_SMALL`）。
pub(crate) fn toolbar_button(bar: Rect, right: f32, i: usize, count: usize) -> Rect {
    let x = right - (count - i) as f32 * BUTTON_SMALL;
    let y = bar.y + (bar.h - BUTTON_SMALL) / 2.0;
    Rect::new(x, y, BUTTON_SMALL, BUTTON_SMALL)
}

/// 返回工具栏收起后移入「⋯」菜单的按钮；`kept` 是工具栏留下的按钮数。
pub fn folded_tools(kept: usize) -> &'static [TreeTool] {
    &TreeTool::ALL[kept.min(TreeTool::ALL.len())..]
}

/// 侧栏显示的内容：文件树、全局搜索，或 Git 的提交视图。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SidebarView {
    /// 文件树。
    #[default]
    Files,
    /// 全局搜索面板。
    Search,
    /// Git 的提交视图：改动列表、提交信息。
    ///
    /// 只在 Git 模块开着、目录在仓库里时有。
    Commit,
    /// 插件的侧栏页面，值为窗口内登记页面时分配的序号，不随插件的增减改变。
    Plugin(u32),
}

impl SidebarView {
    /// 返回悬停提示文字（含快捷键）。插件页面的提示是页面标题，由调用方给出，这里为空串。
    pub fn label(self) -> String {
        match self {
            SidebarView::Plugin(_) => String::new(),
            SidebarView::Files => with_key(t!("workspace-sidebar-files"), Some(Action::ShowFiles)),
            SidebarView::Search => {
                with_key(t!("workspace-sidebar-search"), Some(Action::FindInFiles))
            }
            SidebarView::Commit => {
                with_key(t!("workspace-sidebar-commit"), Some(Action::ShowCommit))
            }
        }
    }
}

/// 总是有的两个侧栏视图。
pub const BASE_VIEWS: [SidebarView; 2] = [SidebarView::Files, SidebarView::Search];

/// 返回窗口左端窗口按钮右侧第一个按钮（侧栏开关）的左边缘。
///
/// 侧栏开关的图标比窗口按钮窄，因此按图标可见的左边缘对齐，而不是按按钮对齐：窗口按钮到图标
/// 的距离都是 [`LEFT_BUTTONS_GAP`]。左端没有窗口按钮时按钮在活动栏里水平居中。
///
/// `left_end` 是本窗口顶栏左端的窗口按钮的右端（红绿灯，或由应用绘制的窗口按钮），没有时
/// 为 0。
pub(crate) fn first_button_x(icon_width: f32, left_end: f32) -> f32 {
    if left_end > 0.0 {
        left_end + LEFT_BUTTONS_GAP - (BUTTON - icon_width) / 2.0
    } else {
        (ACTIVITY_BAR_W - BUTTON) / 2.0
    }
}

/// 活动栏的宽度（逻辑像素）：紧凑的图标栏，不占侧栏的宽度设置。
pub const ACTIVITY_BAR_W: f32 = 40.0;
/// 活动栏中一个视图按钮的高度（逻辑像素）。
pub const ACTIVITY_ITEM_H: f32 = 40.0;
/// 活动栏图标区顶部的留白（逻辑像素）。
pub const ACTIVITY_TOP_GAP: f32 = 0.0;
/// 分段控件里相邻两段之间的缝：选中一段凸起时与旁边一段分开，不贴在一起。
pub const SEGMENT_SPACING: f32 = 2.0;

/// 本窗口侧栏本身的最小宽度，`left_end` 同 `first_button_x`；`_views` 保留接口兼容。
pub fn min_panel_width(left_end: f32, _views: usize) -> f32 {
    let toggle = first_button_x(SIDEBAR_WIDTH, left_end) + BUTTON + 8.0;
    toggle.max(MIN_PANEL_WIDTH).ceil()
}

/// 返回活动栏 `bar` 里各视图按钮的位置，顺序同 `views`：按钮从栏顶开始纵向排列，每个按钮
/// 占满栏宽、高 [`ACTIVITY_ITEM_H`]。
///
/// 每项带一个显示比例（0–1），平时是 1：模块的视图出现、消失途中，对应的按钮按比例变矮，
/// 下面的按钮跟着上移。
pub fn activity_items(
    bar: Rect,
    views: impl Iterator<Item = (SidebarView, f32)> + Clone,
) -> impl Iterator<Item = (Rect, SidebarView)> + Clone {
    // 顶栏那一行留给定栏顶端的侧栏开关，图标从顶栏下沿开始。
    let mut y = bar.y.max(TOP_BAR_END) + ACTIVITY_TOP_GAP;
    views.map(move |(view, share)| {
        let h = ACTIVITY_ITEM_H * share.clamp(0.0, 1.0);
        let rect = Rect::new(bar.x, y, bar.w, h);
        y += h;
        (rect, view)
    })
}

/// 活动栏底部设置按钮离状态栏的间距（逻辑像素）。
const ACTIVITY_BOTTOM_GAP: f32 = 4.0;

/// 返回活动栏 `bar` 底部设置按钮的矩形：与视图按钮同宽同高，贴栏底留出 4 像素。
pub fn activity_settings(bar: Rect) -> Rect {
    let h = ACTIVITY_ITEM_H.min(bar.h).max(0.0);
    let y = (bar.bottom() - ACTIVITY_ITEM_H - ACTIVITY_BOTTOM_GAP).max(bar.y);
    Rect::new(bar.x, y, bar.w, h)
}
