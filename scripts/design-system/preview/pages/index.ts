import type { ComponentType } from "react";
import type { PreviewPageId } from "../../shared/catalog";
import { AccordionPage } from "./components/accordion";
import { ActionIconPage } from "./components/action-icon";
import { AlertPage } from "./components/alert";
import { AppLayoutPage } from "./components/app-layout";
import { AutoCompletePage } from "./components/auto-complete";
import { AvatarPage } from "./components/avatar";
import { BlockPage } from "./components/block";
import { BreadcrumbPage } from "./components/breadcrumb";
import { ButtonPage } from "./components/button";
import { ChatInputPage } from "./components/chat-input";
import { CheckboxPage } from "./components/checkbox";
import { ChoiceMenuPage } from "./components/choice-menu";
import { CodeBlockPage } from "./components/code-block";
import { CollapsiblePage } from "./components/collapsible";
import { CommandMenuPage } from "./components/command-menu";
import { ContextMenuPage } from "./components/context-menu";
import { CopyButtonPage } from "./components/copy-button";
import { DatePickerPage } from "./components/date-picker";
import { DescriptionsPage } from "./components/descriptions";
import { DividerPage } from "./components/divider";
import { DraggablePanelPage } from "./components/draggable-panel";
import { DrawerPage } from "./components/drawer";
import { DropdownMenuPage } from "./components/dropdown-menu";
import { EditableTextPage } from "./components/editable-text";
import { EmptyPage } from "./components/empty";
import { FilterButtonPage } from "./components/filter-button";
import { FilterChipPage } from "./components/filter-chip";
import { FlexPage } from "./components/flex";
import { FormPage } from "./components/form";
import { GalleryPage } from "./components/gallery";
import { GroupBlockPage } from "./components/group-block";
import { GroupCardPage } from "./components/group-card";
import { HotkeyPage } from "./components/hotkey";
import { IconPage } from "./components/icon";
import { InputPage } from "./components/input";
import { KanbanPage } from "./components/kanban";
import { ListPage } from "./components/list";
import { MarkdownPage } from "./components/markdown";
import { ModalPage } from "./components/modal";
import { NavItemPage } from "./components/nav-item";
import { PopoverPage } from "./components/popover";
import { ProgressPage } from "./components/progress";
import { ProgressTagPage } from "./components/progress-tag";
import { QuestionPage } from "./components/question";
import { RadioPage } from "./components/radio";
import { ScrollAreaPage } from "./components/scroll-area";
import { SearchBarPage } from "./components/search-bar";
import { SkeletonPage } from "./components/skeleton";
import { TablePage } from "./components/table";
import { TabsPage } from "./components/tabs";
import { TagPage } from "./components/tag";
import { TaskDockPage } from "./components/task-dock";
import { TextPage } from "./components/text";
import { TextLinkPage } from "./components/text-link";
import { ToastPage } from "./components/toast";
import { ToggleGroupPage } from "./components/toggle-group";
import { ToolbarPage } from "./components/toolbar";
import { TooltipPage } from "./components/tooltip";
import { TreePage } from "./components/tree";
import { UploadPage } from "./components/upload";
import { ValueTriggerPage } from "./components/value-trigger";
import { ColorsPage } from "./foundations/colors";
import { IconsPage } from "./foundations/icons";
import { MotionPage } from "./foundations/motion";
import { RadiusPage } from "./foundations/radius";
import { ShadowsPage } from "./foundations/shadows";
import { SpacingPage } from "./foundations/spacing";
import { TypographyPage } from "./foundations/typography";
import { AdminLayoutPage } from "./layouts/admin";
import { DetailPage } from "./layouts/detail";
import { HomePage } from "./layouts/home";
import { LoginPage } from "./layouts/login";
import { WorkspacePage } from "./layouts/workspace";
import { ConditionsPage } from "./patterns/conditions";
import { PickingPage } from "./patterns/picking";
import { QueryInputPage } from "./patterns/query-input";
import { ReadingPage } from "./patterns/reading";
import { StatesPage } from "./patterns/states";
import { CareerBarPage } from "./product/career-bar";
import { EvidencePage } from "./product/evidence";
import { FollowUpRecordsPage } from "./product/follow-up-records";
import { OrgPickerPage } from "./product/org-picker";
import { PersonDetailPage } from "./product/person-detail";
import { ResultListPage } from "./product/result-list";
import { RosterPage } from "./product/roster";
import { SourcingListsPage } from "./product/sourcing-lists";
import { StatusBadgePage } from "./product/status-badge";
import { ThreadPage } from "./product/thread";
import { TimelinePage } from "./product/timeline";

export const PAGES: Record<PreviewPageId, ComponentType> = {
	"foundations/colors": ColorsPage,
	"foundations/typography": TypographyPage,
	"foundations/spacing": SpacingPage,
	"foundations/radius": RadiusPage,
	"foundations/shadows": ShadowsPage,
	"foundations/icons": IconsPage,
	"foundations/motion": MotionPage,
	"components/gallery": GalleryPage,
	"components/button": ButtonPage,
	"components/action-icon": ActionIconPage,
	"components/icon": IconPage,
	"components/text": TextPage,
	"components/tag": TagPage,
	"components/avatar": AvatarPage,
	"components/hotkey": HotkeyPage,
	"components/input": InputPage,
	"components/upload": UploadPage,
	"components/date-picker": DatePickerPage,
	"components/value-trigger": ValueTriggerPage,
	"components/editable-text": EditableTextPage,
	"components/search-bar": SearchBarPage,
	"components/choice-menu": ChoiceMenuPage,
	"components/auto-complete": AutoCompletePage,
	"components/chat-input": ChatInputPage,
	"components/checkbox": CheckboxPage,
	"components/radio": RadioPage,
	"components/toggle-group": ToggleGroupPage,
	"components/tabs": TabsPage,
	"components/form": FormPage,
	"components/table": TablePage,
	"components/block": BlockPage,
	"components/flex": FlexPage,
	"components/app-layout": AppLayoutPage,
	"components/draggable-panel": DraggablePanelPage,
	"components/nav-item": NavItemPage,
	"components/breadcrumb": BreadcrumbPage,
	"components/divider": DividerPage,
	"components/markdown": MarkdownPage,
	"components/text-link": TextLinkPage,
	"components/descriptions": DescriptionsPage,
	"components/list": ListPage,
	"components/group-block": GroupBlockPage,
	"components/scroll-area": ScrollAreaPage,
	"components/toolbar": ToolbarPage,
	"components/collapsible": CollapsiblePage,
	"components/accordion": AccordionPage,
	"components/group-card": GroupCardPage,
	"components/empty": EmptyPage,
	"components/skeleton": SkeletonPage,
	"components/alert": AlertPage,
	"components/code-block": CodeBlockPage,
	"components/copy-button": CopyButtonPage,
	"components/filter-chip": FilterChipPage,
	"components/filter-button": FilterButtonPage,
	"components/progress": ProgressPage,
	"components/progress-tag": ProgressTagPage,
	"components/question": QuestionPage,
	"components/tooltip": TooltipPage,
	"components/popover": PopoverPage,
	"components/toast": ToastPage,
	"components/dropdown-menu": DropdownMenuPage,
	"components/context-menu": ContextMenuPage,
	"components/modal": ModalPage,
	"components/drawer": DrawerPage,
	"components/task-dock": TaskDockPage,
	"components/tree": TreePage,
	"components/command-menu": CommandMenuPage,
	"components/kanban": KanbanPage,
	"patterns/query-input": QueryInputPage,
	"patterns/conditions": ConditionsPage,
	"patterns/picking": PickingPage,
	"patterns/reading": ReadingPage,
	"patterns/states": StatesPage,
	"product/evidence": EvidencePage,
	"product/career-bar": CareerBarPage,
	"product/timeline": TimelinePage,
	"product/result-list": ResultListPage,
	"product/thread": ThreadPage,
	"product/status-badge": StatusBadgePage,
	"product/org-picker": OrgPickerPage,
	"product/person-detail": PersonDetailPage,
	"product/follow-up-records": FollowUpRecordsPage,
	"product/roster": RosterPage,
	"product/sourcing-lists": SourcingListsPage,
	"layouts/login": LoginPage,
	"layouts/home": HomePage,
	"layouts/workspace": WorkspacePage,
	"layouts/detail": DetailPage,
	"layouts/admin": AdminLayoutPage,
};
