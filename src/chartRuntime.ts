import { init, use } from "echarts/core";
import { BarChart, LineChart, ScatterChart } from "echarts/charts";
import { AriaComponent, DataZoomComponent, GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

// Only used by TrainingTrends; the home/record flow never requests this bundle.
use([CanvasRenderer, GridComponent, LegendComponent, TooltipComponent, DataZoomComponent, AriaComponent, BarChart, LineChart, ScatterChart]);

export { init };
